/**
 * Imports a Word .docx file as clean HTML for the HtmlEditor:
 * paragraphs, headings, bold/italic/underline/sup/sub, lists (numbering),
 * tables (merged cells), pictures, Symbol-font characters, Word equations
 * (OMML) and MathType / Equation Editor objects — both converted to LaTeX.
 *
 * JSZip is loaded lazily, the first time a file is imported.
 */
import { findAll, inlineDisplayStyle as displayStyle, ln, ommlNode, symbolFontChar, tidyLatex, wrapMath } from "@/components/html-editor/math-to-latex"
import { bytesToDataUrl, metafileEquationToLatex, oleEquationToLatex } from "@/components/html-editor/office-equation"
import { metafileToSvgDataUrl } from "@/components/html-editor/metafile"
import { normalizeText, type RichPasteResult } from "@/components/html-editor/rich-paste"

type Zip = {
  file(path: string): { async(type: "string"): Promise<string>; async(type: "uint8array"): Promise<Uint8Array> } | null
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

function wAttr(el: Element | null | undefined, name: string): string | null {
  if (!el) return null
  return el.getAttributeNS?.(W, name) ?? el.getAttribute(`w:${name}`) ?? el.getAttribute(name)
}
function child(el: Element | null | undefined, name: string): Element | null {
  if (!el) return null
  for (const c of Array.from(el.children)) if (ln(c) === name) return c
  return null
}
function children(el: Element, name?: string): Element[] {
  return Array.from(el.children).filter((c) => !name || ln(c) === name)
}
function descendant(el: Element, name: string): Element | null {
  return findAll(el, name)[0] ?? null
}
function onOff(el: Element | null): boolean {
  if (!el) return false
  const v = wAttr(el, "val")
  return v === null || !["0", "false", "off", "none"].includes(v)
}

// ─── numbering ───────────────────────────────────────────────────────────────

interface Level {
  fmt: string
  text: string
  start: number
}

function toRoman(n: number): string {
  const map: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]
  let out = ""
  for (const [v, s] of map) while (n >= v) (out += s), (n -= v)
  return out
}
function toLetter(n: number): string {
  let s = ""
  while (n > 0) {
    n--
    s = String.fromCharCode(97 + (n % 26)) + s
    n = Math.floor(n / 26)
  }
  return s
}
function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case "lowerLetter":
      return toLetter(n)
    case "upperLetter":
      return toLetter(n).toUpperCase()
    case "lowerRoman":
      return toRoman(n)
    case "upperRoman":
      return toRoman(n).toUpperCase()
    case "bullet":
      return "•"
    case "none":
      return ""
    default:
      return String(n)
  }
}

class Numbering {
  private levels = new Map<string, Level[]>()
  private counters = new Map<string, number[]>()

  constructor(xml: Document | null) {
    if (!xml) return
    const abstract = new Map<string, Level[]>()
    for (const an of findAll(xml, "abstractNum")) {
      const lvls: Level[] = []
      for (const lvl of children(an, "lvl")) {
        const i = Number(wAttr(lvl, "ilvl") ?? 0)
        lvls[i] = {
          fmt: wAttr(child(lvl, "numFmt"), "val") ?? "decimal",
          text: wAttr(child(lvl, "lvlText"), "val") ?? "",
          start: Number(wAttr(child(lvl, "start"), "val") ?? 1),
        }
      }
      abstract.set(wAttr(an, "abstractNumId") ?? "", lvls)
    }
    for (const num of findAll(xml, "num")) {
      const id = wAttr(num, "numId") ?? ""
      const lvls = (abstract.get(wAttr(child(num, "abstractNumId"), "val") ?? "") ?? []).slice()
      for (const ov of children(num, "lvlOverride")) {
        const i = Number(wAttr(ov, "ilvl") ?? 0)
        const start = wAttr(child(ov, "startOverride"), "val")
        if (start && lvls[i]) lvls[i] = { ...lvls[i]!, start: Number(start) }
      }
      this.levels.set(id, lvls)
    }
  }

  label(numId: string, ilvl: number): string {
    const lvls = this.levels.get(numId)
    if (!lvls || numId === "0") return ""
    const lvl = lvls[ilvl]
    if (!lvl) return ""
    const counts = this.counters.get(numId) ?? []
    counts[ilvl] = (counts[ilvl] ?? lvl.start - 1) + 1
    counts.length = ilvl + 1 // reset deeper levels
    this.counters.set(numId, counts)
    if (lvl.fmt === "bullet") return "•"
    return lvl.text.replace(/%(\d)/g, (_m, d: string) => {
      const i = Number(d) - 1
      return formatNumber(counts[i] ?? lvls[i]?.start ?? 1, lvls[i]?.fmt ?? "decimal")
    })
  }
}

// ─── converter ───────────────────────────────────────────────────────────────

interface RunStyle {
  b: boolean
  i: boolean
  u: boolean
  s: boolean
  va: "" | "sup" | "sub"
}

class DocxConverter {
  equations = 0
  images = 0
  missing = 0
  private rels = new Map<string, string>()
  private styleNum = new Map<string, { numId: string; ilvl: number }>()
  private styleBasedOn = new Map<string, string>()
  private styleHeading = new Map<string, number>()
  private numbering: Numbering = new Numbering(null)
  private pending: Promise<void>[] = []
  private placeholders = new Map<string, string>()
  private nextId = 0

  constructor(private zip: Zip) {}

  private async readXml(path: string): Promise<Document | null> {
    const f = this.zip.file(path)
    if (!f) return null
    return new DOMParser().parseFromString(await f.async("string"), "application/xml")
  }

  async convert(): Promise<RichPasteResult> {
    const doc = await this.readXml("word/document.xml")
    if (!doc) throw new Error("Bukan file .docx yang valid (word/document.xml tidak ada)")

    const rels = await this.readXml("word/_rels/document.xml.rels")
    if (rels) findAll(rels, "Relationship").forEach((r) => {
      this.rels.set(r.getAttribute("Id") ?? "", r.getAttribute("Target") ?? "")
    })
    this.numbering = new Numbering(await this.readXml("word/numbering.xml"))

    const styles = await this.readXml("word/styles.xml")
    if (styles)
      findAll(styles, "style").forEach((st) => {
        const id = wAttr(st, "styleId") ?? ""
        const numPr = child(child(st, "pPr"), "numPr")
        if (numPr) {
          this.styleNum.set(id, {
            numId: wAttr(child(numPr, "numId"), "val") ?? "",
            ilvl: Number(wAttr(child(numPr, "ilvl"), "val") ?? 0),
          })
        }
        const based = wAttr(child(st, "basedOn"), "val")
        if (based) this.styleBasedOn.set(id, based)
        const name = (wAttr(child(st, "name"), "val") ?? "").toLowerCase()
        const m = name.match(/^heading (\d)$/) ?? (name === "title" ? ["", "1"] : null)
        if (m) this.styleHeading.set(id, Number(m[1]))
      })

    const body = child(doc.documentElement, "body")
    let html = body ? this.blocks(body) : ""
    await Promise.all(this.pending)
    html = html.replace(/\u0000(\d+)\u0000/g, (_m, id: string) => this.placeholders.get(id) ?? "")
    return {
      html: html.replace(/\n{2,}/g, "\n").trim(),
      stats: { equations: this.equations, images: this.images, missing: this.missing, source: "word" },
    }
  }

  private blocks(container: Element): string {
    let out = ""
    for (const el of children(container)) {
      if (ln(el) === "p") out += this.paragraph(el)
      else if (ln(el) === "tbl") out += this.table(el)
      else if (ln(el) === "sdt") out += this.blocks(child(el, "sdtContent") ?? el)
      else if (ln(el) === "customXml") out += this.blocks(el)
    }
    return out
  }

  private styleNumbering(styleId: string | null): { numId: string; ilvl: number } | null {
    for (let id = styleId, guard = 0; id && guard < 10; id = this.styleBasedOn.get(id) ?? null, guard++) {
      const n = this.styleNum.get(id)
      if (n) return n
    }
    return null
  }

  private paragraph(p: Element): string {
    const pPr = child(p, "pPr")
    const styleId = wAttr(child(pPr, "pStyle"), "val")
    const heading = styleId ? this.styleHeading.get(styleId) : undefined

    let prefix = ""
    const numPr = child(pPr, "numPr")
    const num = numPr
      ? { numId: wAttr(child(numPr, "numId"), "val") ?? "", ilvl: Number(wAttr(child(numPr, "ilvl"), "val") ?? 0) }
      : this.styleNumbering(styleId)
    if (num) {
      const label = this.numbering.label(num.numId, num.ilvl)
      if (label) prefix = `${escapeHtml(label)} `
    }

    const content = this.inline(p).trim()
    if (!content.replace(/&nbsp;|<br \/>/g, "").trim()) return ""
    const tag = heading ? `h${Math.min(heading + 1, 6)}` : "p"
    return `\n<${tag}>${prefix}${content}</${tag}>`
  }

  /** Inline content of a paragraph (runs, hyperlinks, equations…). */
  private inline(p: Element): string {
    let out = ""
    let fieldDepth = 0
    let inFieldCode = false
    let open: RunStyle = { b: false, i: false, u: false, s: false, va: "" }
    let buf = ""

    const close = () => {
      if (!buf) return
      let t = buf
      if (open.va) t = `<${open.va}>${t}</${open.va}>`
      if (open.s) t = `<s>${t}</s>`
      if (open.u) t = `<u>${t}</u>`
      if (open.i) t = `<em>${t}</em>`
      if (open.b) t = `<strong>${t}</strong>`
      out += t
      buf = ""
    }
    const emit = (html: string, style: RunStyle) => {
      const same = style.b === open.b && style.i === open.i && style.u === open.u && style.s === open.s && style.va === open.va
      if (!same) {
        close()
        open = style
      }
      buf += html
    }
    const raw = (html: string) => {
      close()
      out += html
    }

    const walk = (el: Element) => {
      for (const c of children(el)) {
        switch (ln(c)) {
          case "r": {
            const rPr = child(c, "rPr")
            const style: RunStyle = {
              b: onOff(child(rPr, "b")),
              i: onOff(child(rPr, "i")),
              u: !!child(rPr, "u") && wAttr(child(rPr, "u"), "val") !== "none",
              s: onOff(child(rPr, "strike")) || onOff(child(rPr, "dstrike")),
              va: ((v) => (v === "superscript" ? "sup" : v === "subscript" ? "sub" : ""))(wAttr(child(rPr, "vertAlign"), "val")),
            }
            if (onOff(child(rPr, "vanish"))) break
            const symbolFont = /symbol/i.test(wAttr(child(rPr, "rFonts"), "ascii") ?? "")
            for (const rc of children(c)) {
              if (ln(rc) === "fldChar") {
                const type = wAttr(rc, "fldCharType")
                if (type === "begin") {
                  fieldDepth++
                  inFieldCode = true
                } else if (type === "separate") inFieldCode = false
                else if (type === "end") {
                  fieldDepth = Math.max(0, fieldDepth - 1)
                  inFieldCode = false
                }
                continue
              }
              if (inFieldCode) continue
              switch (ln(rc)) {
                case "t": {
                  let t = rc.textContent ?? ""
                  if (symbolFont) t = Array.from(t).map((ch) => symbolFontChar(ch.charCodeAt(0))).join("")
                  emit(escapeHtml(normalizeText(t)).replace(/\u00a0/g, "&nbsp;"), style)
                  break
                }
                case "tab":
                  emit("&nbsp;&nbsp;&nbsp;&nbsp;", style)
                  break
                case "br":
                case "cr":
                  raw("<br />")
                  break
                case "noBreakHyphen":
                  emit("-", style)
                  break
                case "sym": {
                  const code = parseInt(wAttr(rc, "char") ?? "0", 16)
                  const font = wAttr(rc, "font") ?? ""
                  emit(escapeHtml(/symbol/i.test(font) ? symbolFontChar(code) : String.fromCharCode(code >= 0xf000 ? code - 0xf000 : code)), style)
                  break
                }
                case "object":
                  raw(this.object(rc))
                  break
                case "drawing":
                case "pict":
                  raw(this.picture(rc))
                  break
                case "AlternateContent": {
                  const choice = child(rc, "Choice") ?? child(rc, "Fallback")
                  if (choice) {
                    const d = descendant(choice, "drawing") ?? descendant(choice, "pict")
                    if (d) raw(this.picture(d))
                  }
                  break
                }
              }
            }
            break
          }
          case "oMath":
          case "oMathPara": {
            if (inFieldCode) break
            const latex = tidyLatex(ommlNode(c))
            if (latex) {
              this.equations++
              raw(escapeHtml(wrapMath(ln(c) === "oMathPara" ? latex : displayStyle(latex), ln(c) === "oMathPara")))
            }
            break
          }
          case "hyperlink":
          case "smartTag":
          case "ins":
          case "fldSimple":
          case "customXml":
            walk(c)
            break
          case "sdt":
            walk(child(c, "sdtContent") ?? c)
            break
          case "del":
          case "pPr":
          case "proofErr":
          case "bookmarkStart":
          case "bookmarkEnd":
            break
        }
      }
    }
    walk(p)
    close()
    return out
  }

  private placeholder(task: Promise<string>): string {
    const id = String(this.nextId++)
    this.pending.push(task.then((html) => void this.placeholders.set(id, html)))
    return `\u0000${id}\u0000`
  }

  private target(rId: string | null): string | null {
    if (!rId) return null
    const t = this.rels.get(rId)
    if (!t) return null
    return t.startsWith("/") ? t.slice(1) : `word/${t.replace(/^\.\//, "")}`
  }

  private sizeFromStyle(el: Element | null): { w?: number; h?: number } {
    const style = el?.getAttribute("style") ?? ""
    const pt = (k: string) => {
      const m = style.match(new RegExp(`${k}:\\s*([\\d.]+)(pt|px|in)`))
      if (!m) return undefined
      const v = Number(m[1])
      return Math.round(m[2] === "pt" ? (v * 96) / 72 : m[2] === "in" ? v * 96 : v)
    }
    return { w: pt("width"), h: pt("height") }
  }

  private object(obj: Element): string {
    const ole = descendant(obj, "OLEObject")
    const progId = ole?.getAttribute("ProgID") ?? ""
    const oleRid = ole?.getAttribute("r:id") ?? null
    const shape = descendant(obj, "shape")
    const imagedata = descendant(obj, "imagedata")
    const imgRid = imagedata?.getAttribute("r:id") ?? null
    const size = this.sizeFromStyle(shape)

    return this.placeholder(
      (async () => {
        if (/^Equation\./i.test(progId)) {
          const path = this.target(oleRid)
          const f = path ? this.zip.file(path) : null
          if (f) {
            const latex = oleEquationToLatex(await f.async("uint8array"))
            if (latex) {
              this.equations++
              return escapeHtml(wrapMath(displayStyle(latex)))
            }
          }
        }
        return this.image(imgRid, size.w, size.h, /^Equation\./i.test(progId))
      })()
    )
  }

  private picture(el: Element): string {
    const blip = descendant(el, "blip")
    const imagedata = descendant(el, "imagedata")
    const rId =
      blip?.getAttribute("r:embed") ?? imagedata?.getAttribute("r:id") ?? null
    const extent = descendant(el, "extent")
    let w: number | undefined
    let h: number | undefined
    if (extent) {
      w = Math.round(Number(extent.getAttribute("cx")) / 9525)
      h = Math.round(Number(extent.getAttribute("cy")) / 9525)
    } else ({ w, h } = this.sizeFromStyle(descendant(el, "shape")))
    if (!rId) return ""
    return this.placeholder(this.image(rId, w, h, false))
  }

  private async image(rId: string | null, w?: number, h?: number, isEquation = false): Promise<string> {
    const path = this.target(rId)
    const f = path ? this.zip.file(path) : null
    if (!path || !f) {
      this.missing++
      return `<mark>[${isEquation ? "rumus" : "gambar"} tidak terbaca]</mark>`
    }
    const bytes = await f.async("uint8array")
    const ext = path.split(".").pop()?.toLowerCase() ?? ""
    if (ext === "wmf" || ext === "emf") {
      // MathType equation saved as a picture: its MTEF data is inside
      const latex = metafileEquationToLatex(bytes)
      if (latex) {
        this.equations++
        return escapeHtml(wrapMath(displayStyle(latex)))
      }
    }
    const mime: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", svg: "image/svg+xml", webp: "image/webp" }
    let src: string | null = null
    if (mime[ext]) src = bytesToDataUrl(bytes, mime[ext]!)
    else if (ext === "emf" || ext === "wmf") src = await metafileToSvgDataUrl(bytes, ext, w, h)
    if (!src) {
      this.missing++
      return `<mark>[${isEquation ? "rumus" : "gambar"} tidak terbaca]</mark>`
    }
    this.images++
    const dims = `${w ? ` width="${w}"` : ""}${h ? ` height="${h}"` : ""}`
    return `<img src="${src}" alt=""${dims} />`
  }

  private table(tbl: Element): string {
    const rows = children(tbl, "tr")
    // grid of cells with vertical-merge tracking
    type Cell = { html: string; colspan: number; rowspan: number; skip: boolean; col: number }
    const grid: Cell[][] = []
    rows.forEach((tr, ri) => {
      const cells: Cell[] = []
      let col = 0
      for (const tc of children(tr, "tc")) {
        const tcPr = child(tc, "tcPr")
        const span = Number(wAttr(child(tcPr, "gridSpan"), "val") ?? 1)
        const vMerge = child(tcPr, "vMerge")
        const mergeType = vMerge ? (wAttr(vMerge, "val") ?? "continue") : null
        const cell: Cell = { html: "", colspan: span, rowspan: 1, skip: false, col }
        if (mergeType === "continue") {
          cell.skip = true
          for (let up = ri - 1; up >= 0; up--) {
            const above = grid[up]!.find((c) => c.col === col && !c.skip)
            if (above) {
              above.rowspan++
              break
            }
          }
        } else {
          cell.html = children(tc)
            .map((x) => (ln(x) === "p" ? this.paragraph(x) : ln(x) === "tbl" ? this.table(x) : ""))
            .join("")
            .trim()
          // a single paragraph in a cell doesn't need its <p>
          const single = cell.html.match(/^<p>([\s\S]*)<\/p>$/)
          if (single && !single[1]!.includes("<p>")) cell.html = single[1]!
        }
        cells.push(cell)
        col += span
      }
      grid.push(cells)
    })
    const body = grid
      .map(
        (cells) =>
          `  <tr>${cells
            .filter((c) => !c.skip)
            .map((c) => `<td${c.colspan > 1 ? ` colspan="${c.colspan}"` : ""}${c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ""}>${c.html}</td>`)
            .join("")}</tr>`
      )
      .join("\n")
    return `\n<table>\n${body}\n</table>`
  }
}


/** Converts a .docx file to editor HTML. */
export async function importDocx(file: Blob | ArrayBuffer | Uint8Array): Promise<RichPasteResult> {
  const { default: JSZip } = await import("jszip")
  const zip = (await JSZip.loadAsync(file)) as unknown as Zip
  return new DocxConverter(zip).convert()
}
