/**
 * Decodes equations and pictures that Microsoft Word puts on the clipboard
 * (RTF) or inside .docx files:
 *
 *  - OLE compound files (CFB) → the "Equation Native" stream
 *  - MathType / Equation Editor 3 binary (MTEF v3 and v5) → LaTeX
 *  - RTF → the ordered list of embedded objects and pictures
 *
 * No dependencies. Works in the browser and in Node/Bun.
 */
import {
  charToLatex,
  escapeLatexText,
  fenceToLatex,
  functionName,
  symbolFontChar,
  tidyLatex,
} from "@/components/html-editor/math-to-latex"

// ─── Compound File Binary (OLE2) reader ──────────────────────────────────────

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const END_OF_CHAIN = 0xfffffffa

function isCfb(buf: Uint8Array, at = 0): boolean {
  return CFB_SIGNATURE.every((b, i) => buf[at + i] === b)
}

/** Reads one named stream (case-insensitive) from an OLE compound file. */
export function readCfbStream(buf: Uint8Array, streamName: string): Uint8Array | null {
  if (buf.length < 512 || !isCfb(buf)) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const u32 = (o: number) => (o + 4 <= buf.length ? dv.getUint32(o, true) : END_OF_CHAIN)
  const secSize = 1 << dv.getUint16(0x1e, true)
  const miniSize = 1 << dv.getUint16(0x20, true)
  const dirStart = u32(0x30)
  const miniCutoff = u32(0x38)
  const miniFatStart = u32(0x3c)
  let difatSector = u32(0x44)
  let difatCount = u32(0x48)

  const fatSectors: number[] = []
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4)
    if (s < END_OF_CHAIN) fatSectors.push(s)
  }
  while (difatSector < END_OF_CHAIN && difatCount-- > 0) {
    const off = (difatSector + 1) * secSize
    for (let j = 0; j < secSize / 4 - 1; j++) {
      const s = u32(off + j * 4)
      if (s < END_OF_CHAIN) fatSectors.push(s)
    }
    difatSector = u32(off + secSize - 4)
  }

  const fat: number[] = []
  for (const s of fatSectors) {
    const off = (s + 1) * secSize
    for (let j = 0; j < secSize / 4; j++) fat.push(u32(off + j * 4))
  }

  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = []
    const seen = new Set<number>()
    for (let s = start; s < END_OF_CHAIN && !seen.has(s) && s < table.length + 1; s = table[s] ?? END_OF_CHAIN) {
      seen.add(s)
      out.push(s)
    }
    return out
  }
  const readChain = (start: number): Uint8Array => {
    const sectors = chain(start, fat)
    const out = new Uint8Array(sectors.length * secSize)
    sectors.forEach((s, i) => out.set(buf.subarray((s + 1) * secSize, (s + 2) * secSize), i * secSize))
    return out
  }

  const dir = readChain(dirStart)
  const ddv = new DataView(dir.buffer)
  type Entry = { name: string; type: number; start: number; size: number }
  const entries: Entry[] = []
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = ddv.getUint16(off + 0x40, true)
    let name = ""
    for (let i = 0; i + 2 < nameLen && i < 64; i += 2) name += String.fromCharCode(ddv.getUint16(off + i, true))
    entries.push({ name, type: dir[off + 0x42]!, start: ddv.getUint32(off + 0x74, true), size: ddv.getUint32(off + 0x78, true) })
  }

  const root = entries.find((e) => e.type === 5)
  const entry = entries.find((e) => e.type === 2 && e.name.toLowerCase() === streamName.toLowerCase())
  if (!entry) return null

  if (entry.size < miniCutoff && root) {
    const miniStream = readChain(root.start)
    const miniFatBytes = readChain(miniFatStart)
    const mdv = new DataView(miniFatBytes.buffer)
    const miniFat: number[] = []
    for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(mdv.getUint32(i, true))
    const sectors = chain(entry.start, miniFat)
    const out = new Uint8Array(sectors.length * miniSize)
    sectors.forEach((s, i) => out.set(miniStream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize))
    return out.subarray(0, entry.size)
  }
  return readChain(entry.start).subarray(0, entry.size)
}

/**
 * Finds the MTEF bytes inside an OLE object (a .docx `oleObjectN.bin`, or RTF
 * `\objdata`, which wraps the same compound file in an OLE1 header).
 */
export function extractMtef(ole: Uint8Array): Uint8Array | null {
  let start = -1
  for (let i = 0; i + 8 <= ole.length && i < 4096; i++) {
    if (isCfb(ole, i)) {
      start = i
      break
    }
  }
  if (start < 0) return null
  const eqn = readCfbStream(ole.subarray(start), "Equation Native")
  if (!eqn || eqn.length < 30) return null
  const hdrLen = eqn[0]! | (eqn[1]! << 8)
  return eqn.subarray(hdrLen)
}

// ─── MTEF parser ─────────────────────────────────────────────────────────────

type MNode =
  | { kind: "line"; items: MNode[]; isNull: boolean }
  | { kind: "char"; typeface: number; code: number; embells: number[] }
  | { kind: "tmpl"; selector: number; variation: number; children: MNode[] }
  | { kind: "pile"; halign: number; lines: MNode[] }
  | { kind: "matrix"; rows: number; cols: number; cells: MNode[] }

class Reader {
  pos = 0
  constructor(public buf: Uint8Array) {}
  get done() {
    return this.pos >= this.buf.length
  }
  u8(): number {
    if (this.pos >= this.buf.length) throw new Error("MTEF: unexpected end")
    return this.buf[this.pos++]!
  }
  u16(): number {
    const lo = this.u8()
    return lo | (this.u8() << 8)
  }
  cstr(): string {
    let s = ""
    for (let c = this.u8(); c !== 0; c = this.u8()) s += String.fromCharCode(c)
    return s
  }
  skip(n: number) {
    this.pos += n
  }
}

function readNudge(r: Reader) {
  const dx = r.u8()
  const dy = r.u8()
  if (dx === 128 && dy === 128) r.skip(4)
}

/** Skips a nibble-encoded dimension array (EQN_PREFS). */
function skipDimensions(r: Reader, count: number) {
  let remaining = count
  let high = true
  let byte = 0
  const nibble = () => {
    if (high) {
      byte = r.u8()
      high = false
      return byte >> 4
    }
    high = true
    return byte & 0x0f
  }
  let first = true
  while (remaining > 0) {
    const n = nibble()
    if (first) {
      first = false // unit nibble
      continue
    }
    if (n === 0x0f) {
      remaining--
      first = true
    }
  }
}

class MtefParser {
  v: number
  r: Reader
  constructor(buf: Uint8Array) {
    this.r = new Reader(buf)
    this.v = this.r.u8()
    if (this.v === 5 || this.v === 4) {
      this.r.skip(4) // platform, product, product version, subversion
      this.r.cstr() // application key
      this.r.u8() // equation options
    } else if (this.v === 3 || this.v === 2) {
      this.r.skip(4)
    } else {
      throw new Error(`MTEF: unsupported version ${this.v}`)
    }
  }

  /** Reads the next record; returns null on END, undefined for non-content records. */
  record(): MNode | null | undefined {
    const r = this.r
    const tagByte = r.u8()
    if (this.v >= 4) return this.recordV5(tagByte)
    return this.recordV3(tagByte)
  }

  /** Top-level records. Trailing bytes after the equation (e.g. inside a WMF) are ignored. */
  topLevel(): MNode[] {
    const out: MNode[] = []
    while (!this.r.done) {
      let n: MNode | null | undefined
      try {
        n = this.record()
      } catch (e) {
        if (out.some(isSlot)) break
        throw e
      }
      if (n === null) break
      if (n) out.push(n)
    }
    return out
  }

  list(): MNode[] {
    const out: MNode[] = []
    while (!this.r.done) {
      const n = this.record()
      if (n === null) break
      if (n) out.push(n)
    }
    return out
  }

  // MTEF 4/5
  recordV5(tag: number): MNode | null | undefined {
    const r = this.r
    switch (tag) {
      case 0:
        return null
      case 1: {
        const opt = r.u8()
        if (opt & 0x08) readNudge(r)
        if (opt & 0x04) r.u16()
        if (opt & 0x02) this.ruler()
        if (opt & 0x01) return { kind: "line", items: [], isNull: true }
        return { kind: "line", items: this.list(), isNull: false }
      }
      case 2: {
        const opt = r.u8()
        if (opt & 0x08) readNudge(r)
        const typeface = r.u8() - 128
        let code = 0
        if (!(opt & 0x20)) code = r.u16()
        if (opt & 0x04) {
          const pos = r.u8()
          if (opt & 0x20) code = pos
        }
        if (opt & 0x10) {
          const pos = r.u16()
          if (opt & 0x20) code = pos
        }
        const embells: number[] = []
        if (opt & 0x01) {
          for (const e of this.list()) if (e.kind === "tmpl" && e.selector === -1) embells.push(e.variation)
        }
        return { kind: "char", typeface, code, embells }
      }
      case 3: {
        const opt = r.u8()
        if (opt & 0x08) readNudge(r)
        const selector = r.u8()
        let variation = r.u8()
        if (variation & 0x80) variation = (variation & 0x7f) | (r.u8() << 8)
        r.u8() // template-specific options
        return { kind: "tmpl", selector, variation, children: this.list() }
      }
      case 4: {
        const opt = r.u8()
        if (opt & 0x08) readNudge(r)
        const halign = r.u8()
        r.u8() // valign
        if (opt & 0x02) this.ruler()
        return { kind: "pile", halign, lines: this.list() }
      }
      case 5: {
        const opt = r.u8()
        if (opt & 0x08) readNudge(r)
        r.u8() // valign
        r.u8() // h_just
        r.u8() // v_just
        const rows = r.u8()
        const cols = r.u8()
        r.skip(Math.floor(((rows + 1) * 2 + 7) / 8))
        r.skip(Math.floor(((cols + 1) * 2 + 7) / 8))
        return { kind: "matrix", rows, cols, cells: this.list() }
      }
      case 6: {
        const opt = r.u8()
        if (opt & 0x08) readNudge(r)
        // Encoded as a pseudo-template so CHAR can collect it.
        return { kind: "tmpl", selector: -1, variation: r.u8(), children: [] }
      }
      case 7:
        this.ruler(true)
        return undefined
      case 8:
        r.u8()
        r.u8()
        return undefined
      case 9: {
        const lsize = r.u8()
        if (lsize === 101) r.u16()
        else if (lsize === 100) {
          r.u8()
          r.u16()
        } else r.u8()
        return undefined
      }
      case 10:
      case 11:
      case 12:
      case 13:
      case 14:
        return undefined
      case 15:
        r.u8()
        return undefined
      case 16: {
        const opt = r.u8()
        r.skip(opt & 0x01 ? 8 : 6)
        if (opt & 0x04) r.cstr()
        return undefined
      }
      case 17:
        r.u8()
        r.cstr()
        return undefined
      case 18: {
        r.u8() // options
        skipDimensions(r, r.u8()) // sizes
        skipDimensions(r, r.u8()) // spacing
        const styles = r.u8()
        for (let i = 0; i < styles; i++) {
          if (r.u8() !== 0) r.u8()
        }
        return undefined
      }
      case 19:
        r.cstr()
        return undefined
      default:
        if (tag >= 100) {
          r.skip(r.u16())
          return undefined
        }
        throw new Error(`MTEF: unknown record ${tag}`)
    }
  }

  // MTEF 2/3: record type in low nibble, options in high nibble
  recordV3(tagByte: number): MNode | null | undefined {
    const r = this.r
    const tag = tagByte & 0x0f
    const opt = tagByte >> 4
    if (tag === 0) return null
    if (tag >= 1 && tag <= 6 && opt & 0x08) readNudge(r)
    switch (tag) {
      case 1:
        if (opt & 0x04) r.u16()
        if (opt & 0x02) this.ruler()
        if (opt & 0x01) return { kind: "line", items: [], isNull: true }
        return { kind: "line", items: this.list(), isNull: false }
      case 2: {
        const typeface = r.u8() - 128
        const code = r.u16()
        const embells: number[] = []
        if (opt & 0x02) {
          for (const e of this.list()) if (e.kind === "tmpl" && e.selector === -1) embells.push(e.variation)
        }
        return { kind: "char", typeface, code, embells, v3: true } as MNode
      }
      case 3: {
        const selector = r.u8()
        const variation = r.u8()
        r.u8()
        return { kind: "tmpl", selector: 1000 + selector, variation, children: this.list() }
      }
      case 4: {
        const halign = r.u8()
        r.u8()
        if (opt & 0x02) this.ruler()
        return { kind: "pile", halign, lines: this.list() }
      }
      case 5: {
        r.u8()
        r.u8()
        r.u8()
        const rows = r.u8()
        const cols = r.u8()
        r.skip(Math.floor(((rows + 1) * 2 + 7) / 8))
        r.skip(Math.floor(((cols + 1) * 2 + 7) / 8))
        return { kind: "matrix", rows, cols, cells: this.list() }
      }
      case 6:
        return { kind: "tmpl", selector: -1, variation: r.u8(), children: [] }
      case 7:
        this.ruler(true)
        return undefined
      case 8:
        r.u8()
        r.u8()
        r.cstr()
        return undefined
      case 9: {
        const lsize = r.u8()
        if (lsize === 101) r.u16()
        else if (lsize === 100) {
          r.u8()
          r.u16()
        } else r.u8()
        return undefined
      }
      default:
        return undefined
    }
  }

  ruler(isRecord = false) {
    const r = this.r
    if (!isRecord && this.v >= 4) {
      // a RULER record follows, with its own tag
      r.u8()
    } else if (!isRecord && this.v < 4) {
      r.u8()
    }
    const n = r.u8()
    r.skip(n * 3)
  }
}

// ─── MTEF → LaTeX ────────────────────────────────────────────────────────────

const TF_TEXT = 1
const TF_FUNCTION = 2

const EMBELL: Record<number, [string, string]> = {
  2: ["\\dot{", "}"],
  3: ["\\ddot{", "}"],
  4: ["\\dddot{", "}"],
  5: ["", "'"],
  6: ["", "''"],
  7: ["{}^\\backprime ", ""],
  8: ["\\tilde{", "}"],
  9: ["\\hat{", "}"],
  10: ["\\not ", ""],
  11: ["\\vec{", "}"],
  12: ["\\overleftarrow{", "}"],
  13: ["\\overleftrightarrow{", "}"],
  14: ["\\vec{", "}"],
  15: ["\\overleftarrow{", "}"],
  16: ["\\not ", ""],
  17: ["\\bar{", "}"],
  18: ["", "'''"],
  19: ["\\overgroup{", "}"],
  20: ["\\undergroup{", "}"],
}

function mtCodeToChar(code: number, typeface: number, v3: boolean): string {
  // MathType spacing characters
  if (code >= 0xef00 && code <= 0xef0f) {
    if (code === 0xef00 || code === 0xef08) return ""
    if (code === 0xef05 || code === 0xef06) return "\u2003"
    return "\u2009"
  }
  if (code >= 0xf000 && code <= 0xf0ff) return symbolFontChar(code - 0xf000)
  if (v3 && code < 256 && (typeface === 4 || typeface === 5 || typeface === 6)) return symbolFontChar(code)
  if (code >= 0xe000 && code <= 0xf8ff) {
    // MT Extra private-use glyphs we know about
    const extra: Record<number, string> = { 0xeb1a: "…", 0xec0c: "⋯", 0xec0b: "⋮", 0xec0d: "⋱", 0xe98f: "→" }
    return extra[code] ?? ""
  }
  return String.fromCodePoint(code)
}

type CharNode = Extract<MNode, { kind: "char" }> & { v3?: boolean }

function isSlot(n: MNode): boolean {
  return n.kind === "line" || n.kind === "pile" || n.kind === "matrix"
}

class LatexWriter {
  render(n: MNode | undefined): string {
    if (!n) return ""
    switch (n.kind) {
      case "line":
        return n.isNull ? "" : this.renderItems(n.items)
      case "pile": {
        const lines = n.lines.filter(isSlot).map((l) => this.render(l))
        if (lines.length <= 1) return lines[0] ?? ""
        if (n.halign === 4) {
          // relational alignment: align at the first relation in each line
          const rows = lines.map((l) => l.replace(/(=|\\le |\\ge |\\ne |<|>|\\approx )/, "&$1"))
          return `\\begin{aligned}${rows.join(" \\\\ ")}\\end{aligned}`
        }
        const col = n.halign === 1 ? "l" : n.halign === 3 ? "r" : "c"
        return `\\begin{array}{${col}}${lines.join(" \\\\ ")}\\end{array}`
      }
      case "matrix": {
        const cells = n.cells.filter(isSlot).map((c) => this.render(c))
        const rows: string[] = []
        for (let i = 0; i < n.rows; i++) rows.push(cells.slice(i * n.cols, (i + 1) * n.cols).join(" & "))
        return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`
      }
      case "char":
        return this.renderChar(n as CharNode)
      case "tmpl":
        return this.renderTemplate(n)
    }
  }

  renderChar(n: CharNode): string {
    const ch = mtCodeToChar(n.code, n.typeface, Boolean(n.v3))
    let tex = charToLatex(ch)
    for (const e of n.embells) {
      const [pre, post] = EMBELL[e] ?? ["", ""]
      tex = `${pre}${tex.trim()}${post}`
    }
    return tex
  }

  renderItems(items: MNode[]): string {
    let out = ""
    let text = ""
    let func = ""
    const flush = () => {
      if (text) {
        out += `\\text{${escapeLatexText(text)}}`
        text = ""
      }
      if (func) {
        out += functionName(func)
        func = ""
      }
    }
    for (const item of items) {
      if (item.kind === "char") {
        const c = item as CharNode
        const ch = mtCodeToChar(c.code, c.typeface, Boolean(c.v3))
        if (c.typeface === TF_TEXT && !c.embells.length) {
          if (func) flush()
          text += ch
          continue
        }
        if (c.typeface === TF_FUNCTION && /^[A-Za-z]$/.test(ch) && !c.embells.length) {
          if (text) flush()
          func += ch
          continue
        }
        flush()
        if (ch === " ") continue
        out += this.renderChar(c)
        continue
      }
      flush()
      out += this.render(item)
    }
    flush()
    return out
  }

  renderTemplate(n: Extract<MNode, { kind: "tmpl" }>): string {
    const slots = n.children.filter(isSlot)
    const chars = n.children.filter((c): c is CharNode => c.kind === "char")
    const s = (i: number) => this.render(slots[i])
    const charText = (c: CharNode | undefined) => (c ? mtCodeToChar(c.code, c.typeface, Boolean(c.v3)) : "")
    const sel = n.selector
    const v = n.variation

    const fence = (defL: string, defR: string) => {
      let l = defL
      let rgt = defR
      if (chars.length >= 2) {
        l = charText(chars[0])
        rgt = charText(chars[1])
      } else if (chars.length === 1) {
        if (v & 0x0001 && !(v & 0x0002)) {
          l = charText(chars[0])
          rgt = ""
        } else if (v & 0x0002 && !(v & 0x0001)) {
          l = ""
          rgt = charText(chars[0])
        }
      }
      return `\\left${fenceToLatex(l, "left")}${s(0)}\\right${fenceToLatex(rgt, "right")}`
    }
    const bigOp = (fallback: string) => {
      const op = charText(chars[0]) || fallback
      let tex = charToLatex(op).trim()
      const lo = s(1)
      const hi = s(2)
      if (lo) tex += `_{${lo}}`
      if (hi) tex += `^{${hi}}`
      return `${tex} ${s(0)}`
    }
    const scripts = (sub: string, sup: string, pre = false) => {
      let tex = ""
      if (sub) tex += `_{${sub}}`
      if (sup) tex += `^{${sup}}`
      return pre ? `{}${tex}` : tex
    }

    // MTEF 3 selectors (offset by 1000)
    if (sel >= 1000) {
      const t = sel - 1000
      if (t <= 12) {
        const defs: [string, string][] = [
          ["⟨", "⟩"], ["(", ")"], ["{", "}"], ["[", "]"], ["|", "|"], ["‖", "‖"], ["⌊", "⌋"], ["⌈", "⌉"],
          ["[", "["], ["]", "]"], ["]", "["], ["[", ")"], ["(", "]"],
        ]
        const [l, r] = defs[t]!
        return fence(l, r)
      }
      if (t === 13) return v === 0 || !s(1) ? `\\sqrt{${s(0)}}` : `\\sqrt[${s(1)}]{${s(0)}}`
      if (t === 14) return v & 0x01 ? `\\tfrac{${s(0)}}{${s(1)}}` : `\\frac{${s(0)}}{${s(1)}}`
      if (t === 15 || t === 44) {
        const nonEmpty = slots.map((x) => this.render(x))
        if (v === 0) return scripts("", nonEmpty.filter(Boolean).pop() ?? "", t === 44)
        if (v === 1) return scripts(nonEmpty.find(Boolean) ?? "", "", t === 44)
        return scripts(nonEmpty[0] ?? "", nonEmpty[1] ?? "", t === 44)
      }
      if (t === 16) return `\\underline{${s(0)}}`
      if (t === 17) return `\\overline{${s(0)}}`
      if (t >= 18 && t <= 20) return `\\xrightarrow[${s(1)}]{${s(0)}}`
      if (t >= 21 && t <= 26) return bigOp(["∫", "∬", "∭", "∫", "∬", "∭"][t - 21]!)
      if (t === 27) return `\\underbrace{${s(0)}}_{${s(1)}}`
      if (t === 28) return `\\overbrace{${s(0)}}^{${s(1)}}`
      if (t >= 29 && t <= 38) return bigOp(["∑", "∑", "∏", "∏", "∐", "∐", "⋃", "⋃", "⋂", "⋂"][t - 29]!)
      if (t === 39) return `${s(0).trim()}${scripts(s(1), s(2))} `
      if (t === 40) return `${s(1)}\\overline{)${s(0)}}`
      if (t === 41) return `{${s(0)}}/{${s(1)}}`
      if (t === 42 || t === 43) return bigOp(t === 42 ? "∫" : "∑")
      if (t === 45) return `\\left\\langle ${s(0)} \\middle| ${s(1)} \\right\\rangle`
      if (t === 46) return `\\underrightarrow{${s(0)}}`
      if (t === 47) return `\\overrightarrow{${s(0)}}`
      if (t === 48) return `\\overgroup{${s(0)}}`
      return slots.map((x) => this.render(x)).join("")
    }

    // MTEF 5 selectors
    switch (sel) {
      case 0:
        return fence("⟨", "⟩")
      case 1:
        return fence("(", ")")
      case 2:
        return fence("{", "}")
      case 3:
        return fence("[", "]")
      case 4:
        return fence("|", "|")
      case 5:
        return fence("‖", "‖")
      case 6:
        return fence("⌊", "⌋")
      case 7:
        return fence("⌈", "⌉")
      case 8:
        return fence("⟦", "⟧")
      case 9:
        return fence("(", ")")
      case 10:
        return v & 0x0001 && s(1) ? `\\sqrt[${s(1)}]{${s(0)}}` : `\\sqrt{${s(0)}}`
      case 11:
        if (v & 0x0004) return `{${s(0)}}/{${s(1)}}`
        return v & 0x0001 ? `\\tfrac{${s(0)}}{${s(1)}}` : `\\frac{${s(0)}}{${s(1)}}`
      case 12:
        return `\\underline{${s(0)}}`
      case 13:
        return `\\overline{${s(0)}}`
      case 14:
        return `\\xrightarrow[${s(1)}]{${s(0)}}`
      case 15: {
        const kind = v & 0x0003
        let fallback = kind === 2 ? "∬" : kind === 3 ? "∭" : "∫"
        if (v & 0x0004) fallback = "∮"
        return bigOp(fallback)
      }
      case 16:
        return bigOp("∑")
      case 17:
        return bigOp("∏")
      case 18:
        return bigOp("∐")
      case 19:
        return bigOp("⋃")
      case 20:
        return bigOp("⋂")
      case 21:
        return bigOp("∫")
      case 22:
        return bigOp("∑")
      case 23:
        return `${s(0).trim()}${scripts(s(1), s(2))} `
      case 24:
        return v & 0x0001 ? `\\overbrace{${s(0)}}^{${s(1)}}` : `\\underbrace{${s(0)}}_{${s(1)}}`
      case 25:
        return v & 0x0001 ? `\\overbrace{${s(0)}}^{${s(1)}}` : `\\underbrace{${s(0)}}_{${s(1)}}`
      case 26:
        return `${s(1)}\\overline{)${s(0)}}`
      case 27:
        return scripts(s(0), "", Boolean(v & 0x0001))
      case 28:
        return scripts("", slots.length > 1 ? s(1) : s(0), Boolean(v & 0x0001))
      case 29:
        return scripts(s(0), s(1), Boolean(v & 0x0001))
      case 30:
        return `\\left\\langle ${s(0)} \\middle| ${s(1)} \\right\\rangle`
      case 31: {
        const under = v & 0x0004
        const both = (v & 0x0003) === 0x0003
        const left = (v & 0x0003) === 0x0001
        const dir = both ? "leftright" : left ? "left" : "right"
        return `\\${under ? "under" : "over"}${dir}arrow{${s(0)}}`
      }
      case 32:
        return `\\widetilde{${s(0)}}`
      case 33:
        return `\\widehat{${s(0)}}`
      case 34:
        return `\\overgroup{${s(0)}}`
      case 35:
        return `\\left.${s(0)}\\right|`
      case 36:
        return `\\cancel{${s(0)}}`
      case 37:
        return `\\boxed{${s(0)}}`
      default:
        return slots.map((x) => this.render(x)).join("")
    }
  }
}

/** Converts raw MTEF bytes (MathType / Equation Editor 3) to LaTeX. */
export function mtefToLatex(mtef: Uint8Array): string {
  const parser = new MtefParser(mtef)
  const nodes = parser.topLevel()
  const writer = new LatexWriter()
  const body = nodes
    .filter(isSlot)
    .map((n) => writer.render(n))
    .join("")
  return tidyLatex(body)
}

/** Converts an OLE object (docx `oleObjectN.bin` or RTF objdata) to LaTeX. */
export function oleEquationToLatex(ole: Uint8Array): string | null {
  try {
    const mtef = extractMtef(ole)
    if (!mtef) return null
    const tex = mtefToLatex(mtef)
    return tex || null
  } catch {
    return null
  }
}

/**
 * MathType also embeds its equation data (MTEF) inside the WMF/EMF pictures
 * it produces, so an equation that was pasted "as picture" can still be
 * turned back into LaTeX.
 */
export function metafileEquationToLatex(bytes: Uint8Array): string | null {
  for (let i = 5; i + 4 <= bytes.length; i++) {
    // "DSMT" is the application key inside the MTEF 4/5 header
    if (bytes[i] === 0x44 && bytes[i + 1] === 0x53 && bytes[i + 2] === 0x4d && bytes[i + 3] === 0x54) {
      const start = i - 5
      if (bytes[start] !== 5 && bytes[start] !== 4) continue
      try {
        const tex = mtefToLatex(bytes.subarray(start))
        if (tex) return tex
      } catch {
        /* keep looking */
      }
    }
  }
  return null
}

// ─── RTF: ordered objects & pictures ─────────────────────────────────────────

export type RtfItem =
  | { type: "equation"; latex: string | null; image: RtfImage | null }
  | { type: "image"; image: RtfImage | null }

export interface RtfImage {
  mime: "image/png" | "image/jpeg" | "image/x-emf" | "image/x-wmf"
  bytes: Uint8Array
}

interface RtfGroup {
  words: string[]
  children: (RtfGroup | string)[]
}

function parseRtf(rtf: string): RtfGroup {
  const root: RtfGroup = { words: [], children: [] }
  const stack: RtfGroup[] = [root]
  let cur = root
  let text = ""
  const flushText = () => {
    if (text) {
      cur.children.push(text)
      text = ""
    }
  }
  const n = rtf.length
  for (let i = 0; i < n; i++) {
    const c = rtf[i]!
    if (c === "{") {
      flushText()
      const g: RtfGroup = { words: [], children: [] }
      cur.children.push(g)
      stack.push(g)
      cur = g
    } else if (c === "}") {
      flushText()
      stack.pop()
      cur = stack[stack.length - 1] ?? root
    } else if (c === "\\") {
      const next = rtf[i + 1]
      if (next && /[a-zA-Z]/.test(next)) {
        let j = i + 1
        while (j < n && /[a-zA-Z]/.test(rtf[j]!)) j++
        const word = rtf.slice(i + 1, j)
        let k = j
        if (rtf[k] === "-") k++
        while (k < n && /[0-9]/.test(rtf[k]!)) k++
        const param = rtf.slice(j, k)
        if (rtf[k] === " ") k++
        if (word === "bin") {
          // raw binary: skip it (rare on the clipboard)
          k += Number(param) || 0
        }
        flushText()
        cur.words.push(word + param)
        i = k - 1
      } else if (next === "*") {
        cur.words.push("*")
        i++
      } else if (next === "'") {
        i += 3
      } else {
        i++
      }
    } else if (c !== "\r" && c !== "\n") {
      text += c
    }
  }
  flushText()
  return root
}

function groupText(g: RtfGroup): string {
  return g.children.filter((c): c is string => typeof c === "string").join("")
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "")
  const out = new Uint8Array(clean.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16)
  return out
}

function firstWord(g: RtfGroup): string {
  return (g.words[0] === "*" ? g.words[1] : g.words[0]) ?? ""
}

function hasWord(g: RtfGroup, w: string) {
  return g.words.some((x) => x === w || x.startsWith(w) && /^\d+$/.test(x.slice(w.length)))
}

function pictToImage(g: RtfGroup): RtfImage | null {
  const mime = hasWord(g, "pngblip")
    ? "image/png"
    : hasWord(g, "jpegblip")
      ? "image/jpeg"
      : hasWord(g, "emfblip")
        ? "image/x-emf"
        : hasWord(g, "wmetafile")
          ? "image/x-wmf"
          : null
  if (!mime) return null
  return { mime, bytes: hexToBytes(groupText(g)) }
}

function findPict(g: RtfGroup): RtfImage | null {
  // Prefer a PNG/JPEG rendition (\shppict) over a metafile one (\nonshppict).
  let fallback: RtfImage | null = null
  const visit = (x: RtfGroup): RtfImage | null => {
    const w = firstWord(x)
    if (w === "pict") {
      const img = pictToImage(x)
      if (img && (img.mime === "image/png" || img.mime === "image/jpeg")) return img
      fallback ??= img
      return null
    }
    for (const c of x.children) {
      if (typeof c === "string") continue
      const found = visit(c)
      if (found) return found
    }
    return null
  }
  return visit(g) ?? fallback
}

/** LaTeX from a MathType metafile inside an RTF picture group, if any. */
function metafilePictLatex(g: RtfGroup): string | null {
  let found: string | null = null
  const visit = (x: RtfGroup) => {
    if (found) return
    if (firstWord(x) === "pict" && (hasWord(x, "wmetafile") || hasWord(x, "emfblip"))) {
      const hex = groupText(x)
      // cheap check for "DSMT" (44 53 4d 54) before decoding
      if (/44\s*53\s*4d\s*54/i.test(hex)) found = metafileEquationToLatex(hexToBytes(hex))
      return
    }
    for (const c of x.children) if (typeof c !== "string") visit(c)
  }
  visit(g)
  return found
}

/**
 * Lists the embedded objects and pictures of an RTF document in reading
 * order. Word writes one `<img>` per item in its clipboard HTML, in the same
 * order, so the two lists can be zipped together.
 */
export function extractRtfItems(rtf: string): RtfItem[] {
  const items: RtfItem[] = []
  const walk = (g: RtfGroup) => {
    const w = firstWord(g)
    if (w === "object") {
      let objclass = ""
      let objdata = ""
      let result: RtfGroup | null = null
      for (const c of g.children) {
        if (typeof c === "string") continue
        const cw = firstWord(c)
        if (cw === "objclass") objclass = groupText(c)
        else if (cw === "objdata") objdata = groupText(c)
        else if (cw === "result") result = c
      }
      const image = result ? findPict(result) : null
      if (/^Equation\./i.test(objclass.trim())) {
        const latex = (objdata ? oleEquationToLatex(hexToBytes(objdata)) : null) ?? (result ? metafilePictLatex(result) : null)
        items.push({ type: "equation", latex, image })
      } else {
        items.push({ type: "image", image })
      }
      return
    }
    if (w === "nonshppict" || w === "mmathPict" || w === "fonttbl" || w === "stylesheet" || w === "info") return
    if (w === "shppict" || w === "pict") {
      const image = findPict(g)
      const latex = metafilePictLatex(g)
      items.push(latex ? { type: "equation", latex, image } : { type: "image", image })
      return
    }
    for (const c of g.children) if (typeof c !== "string") walk(c)
  }
  walk(parseRtf(rtf))
  return items
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return `data:${mime};base64,${btoa(bin)}`
}
