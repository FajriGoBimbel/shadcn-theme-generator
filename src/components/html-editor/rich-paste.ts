/**
 * Turns rich clipboard content (Microsoft Word, Google Docs, LibreOffice, web
 * pages, PDF viewers) into clean HTML for the HtmlEditor, converting math to
 * LaTeX (`$…$`) along the way:
 *
 *  - MathType / Equation Editor objects → decoded from the clipboard RTF
 *  - Word equations (OMML)              → read from Word's HTML
 *  - MathML / KaTeX / MathJax           → TeX annotation or MathML conversion
 *  - Symbol-font characters             → proper Unicode (−, ×, α, …)
 *  - Pasted pictures                    → data URLs (PNG/JPEG, WMF/EMF → SVG)
 */
import {
  inlineDisplayStyle as displayStyle,
  fixSymbolPrivateUse,
  mathmlToLatex,
  ommlXmlToLatex,
  symbolFontText,
  wrapMath,
} from "@/components/html-editor/math-to-latex"
import {
  bytesToDataUrl,
  extractRtfItems,
  metafileEquationToLatex,
  type RtfImage,
  type RtfItem,
} from "@/components/html-editor/office-equation"
import { metafileToSvgDataUrl } from "@/components/html-editor/metafile"

export interface RichPasteStats {
  equations: number
  images: number
  /** Equations or pictures that could not be recovered. */
  missing: number
  source: "word" | "wordcraft" | "google-docs" | "libreoffice" | "web" | "pdf" | "text"
}

export interface RichPasteResult {
  html: string
  stats: RichPasteStats
}

// ─── helpers ─────────────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const escapeAttr = (s: string) => escapeHtml(s).replace(/"/g, "&quot;")

const LIGATURES: Record<string, string> = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" }

/** Character-level cleanup shared by every source. */
export function normalizeText(text: string): string {
  return fixSymbolPrivateUse(text)
    .replace(/[ﬀﬁﬂﬃﬄﬅﬆ]/g, (c) => LIGATURES[c] ?? c)
    .replace(/\u00ad/g, "") // soft hyphen
    .replace(/\u2028|\u2029/g, "\n")
}

function detectSource(html: string): RichPasteStats["source"] {
  if (/urn:schemas-microsoft-com:office|mso-|class="?Mso/i.test(html)) return "word"
  if (/docs-internal-guid/i.test(html)) return "google-docs"
  if (/LibreOffice|OpenOffice/i.test(html)) return "libreoffice"
  if (/content="WordCraft"/i.test(html)) return "wordcraft"
  return "web"
}

/** HTML copied from code editors (VS Code, JetBrains…) is really plain text. */
function looksLikeCode(html: string): boolean {
  const body = html.replace(/^[\s\S]*?<body[^>]*>/i, "").slice(0, 600)
  return /white-space:\s*pre/i.test(body) || /^\s*(<!--StartFragment-->)?\s*<pre[\s>]/i.test(body)
}

// ─── Word HTML pre-processing ────────────────────────────────────────────────

interface Prepared {
  html: string
  omml: string[]
}

function prepareOfficeHtml(raw: string): Prepared {
  let html = raw
  const start = html.indexOf("<!--StartFragment-->")
  const end = html.lastIndexOf("<!--EndFragment-->")
  if (start !== -1 && end > start) html = html.slice(start + 20, end)
  else html = html.replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "")

  const omml: string[] = []
  html = html
    // Word equations: keep the OMML, drop the picture fallback
    .replace(/<!--\[if gte msEquation 12\]>([\s\S]*?)<!\[endif\]-->/gi, (_m, xml: string) => {
      omml.push(xml)
      return `<span data-omml="${omml.length - 1}"></span>`
    })
    .replace(/<!\[if !msEquation\]>[\s\S]*?<!\[endif\]>/gi, "")
    // VML shapes: the <img> in the !vml branch is what we keep
    .replace(/<!--\[if gte vml 1\]>[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<!\[if [^\]]*\]>|<!\[endif\]>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?(o|v|w|m|st1|x):[^>]*>/gi, "")
    .replace(/<(style|xml|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<(meta|link)[^>]*>/gi, "")
  return { html, omml }
}

// ─── DOM → clean HTML ────────────────────────────────────────────────────────

const BLOCK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "li", "ul", "ol", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "pre", "hr", "div", "section", "article", "header", "footer", "figure", "figcaption", "dl", "dt", "dd"])
const KEEP = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "li", "ul", "ol", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "pre", "code", "hr", "br", "sup", "sub", "strong", "em", "u", "s", "a", "img", "figure", "figcaption"])
const RENAME: Record<string, string> = { b: "strong", i: "em", strike: "s", del: "s", ins: "u", var: "em", cite: "em" }
const DROP = new Set(["script", "style", "noscript", "template", "iframe", "object", "embed", "button", "input", "select", "textarea", "svg", "canvas", "video", "audio", "head", "title", "meta", "link"])

function styleOf(el: Element): string {
  return (el.getAttribute("style") ?? "").toLowerCase()
}

function inlineWrappers(el: Element): string[] {
  const st = styleOf(el)
  const tags: string[] = []
  if (/font-weight:\s*(bold|[6-9]00)/.test(st)) tags.push("strong")
  if (/font-style:\s*italic/.test(st)) tags.push("em")
  if (/text-decoration[^;]*underline/.test(st)) tags.push("u")
  if (/text-decoration[^;]*line-through/.test(st)) tags.push("s")
  if (/vertical-align:\s*super/.test(st)) tags.push("sup")
  else if (/vertical-align:\s*sub/.test(st)) tags.push("sub")
  return tags
}

function isSymbolFont(el: Element): boolean {
  const st = styleOf(el)
  return /font-family:\s*["']?symbol/.test(st) || /mso-symbol-font-family:\s*symbol/.test(st) || (el.getAttribute("face") ?? "").toLowerCase() === "symbol"
}

interface SerializeCtx {
  symbol: boolean
  pre: boolean
}

function serializeChildren(node: Node, ctx: SerializeCtx): string {
  let out = ""
  node.childNodes.forEach((c) => (out += serialize(c, ctx)))
  return out
}

function serialize(node: Node, ctx: SerializeCtx): string {
  if (node.nodeType === 3) {
    let t = node.textContent ?? ""
    if (ctx.symbol) t = symbolFontText(t)
    t = normalizeText(t)
    if (!ctx.pre) t = t.replace(/[\t\n\r ]+/g, " ")
    return escapeHtml(t).replace(/\u00a0/g, "&nbsp;")
  }
  if (node.nodeType !== 1) return ""
  const el = node as Element
  const tag = el.localName.toLowerCase()
  if (DROP.has(tag)) return ""
  if (el.getAttribute("data-math") !== null) return escapeHtml(el.getAttribute("data-math")!)
  if (/mso-list:\s*ignore/i.test(styleOf(el)) && tag === "span") {
    // Word's list numbering ("1.", "(A)", "•") followed by padding
    return escapeHtml(normalizeText((el.textContent ?? "").replace(/[\u00a0\s]+$/, ""))) + " "
  }
  if (/display:\s*none/.test(styleOf(el))) return ""

  const child: SerializeCtx = { symbol: ctx.symbol || isSymbolFont(el), pre: ctx.pre || tag === "pre" }
  const name = RENAME[tag] ?? tag

  if (name === "br") return "<br />"
  if (name === "hr") return "\n<hr />\n"
  if (name === "img") {
    const src = el.getAttribute("src") ?? ""
    if (!src) return ""
    const alt = el.getAttribute("alt") ?? ""
    const w = el.getAttribute("width")
    const h = el.getAttribute("height")
    return `<img src="${escapeAttr(src)}"${alt ? ` alt="${escapeAttr(alt)}"` : ""}${w ? ` width="${escapeAttr(w)}"` : ""}${h ? ` height="${escapeAttr(h)}"` : ""} />`
  }

  let inner = serializeChildren(el, child)

  // Google Docs wraps everything in <b style="font-weight:normal">
  if (name === "strong" && /font-weight:\s*(normal|400)/.test(styleOf(el))) return inner

  if (KEEP.has(name)) {
    if (name === "a") {
      const href = el.getAttribute("href") ?? ""
      if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return inner
      return `<a href="${escapeAttr(href)}">${inner}</a>`
    }
    if (name === "td" || name === "th") {
      const attrs = ["colspan", "rowspan"]
        .map((a) => (el.getAttribute(a) && el.getAttribute(a) !== "1" ? ` ${a}="${escapeAttr(el.getAttribute(a)!)}"` : ""))
        .join("")
      // a cell holding a single paragraph doesn't need the <p>
      const trimmed = inner.trim()
      const single = trimmed.match(/^<p>([\s\S]*)<\/p>$/)
      const body = single && !single[1]!.includes("<p>") ? single[1]! : trimmed
      return `<${name}${attrs}>${body}</${name}>`
    }
    if (BLOCK.has(name)) {
      const text = inner.replace(/&nbsp;|<br \/>/g, " ").trim()
      if (!text && !/<img|<table|<hr/.test(inner) && name !== "td" && name !== "th") return ""
      const body = name === "pre" ? inner : inner.trim()
      return `\n<${name}>${body}</${name}>\n`
    }
    if (!inner.trim() && name !== "code") return inner
    return `<${name}>${inner}</${name}>`
  }

  // unknown/presentational element: keep content, honour inline styles
  for (const t of inlineWrappers(el).reverse()) if (inner.trim()) inner = `<${t}>${inner}</${t}>`
  if (BLOCK.has(name)) {
    const text = inner.replace(/&nbsp;|<br \/>/g, " ").trim()
    if (!text && !/<img|<table/.test(inner)) return ""
    // a div/section of plain inline content becomes a paragraph
    return /\n<(p|h\d|ul|ol|table|blockquote|div|pre)/.test(inner) ? `\n${inner}\n` : `\n<p>${inner.trim()}</p>\n`
  }
  return inner
}

function prettify(html: string): string {
  return html
    .replace(/\n{2,}/g, "\n")
    .replace(/<(\/?)(table|thead|tbody|tfoot|ul|ol)>/g, "\n<$1$2>\n")
    .replace(/<tr>/g, "\n  <tr>")
    .replace(/<\/tr>/g, "</tr>\n")
    .replace(/<li>/g, "\n  <li>")
    .replace(/\n\s*\n/g, "\n")
    .replace(/(&nbsp;\s*){2,}(?=<\/(p|td|th|li)>)/g, "")
    .trim()
}

// ─── images & equations ──────────────────────────────────────────────────────

async function rtfImageToSrc(img: RtfImage | null, width?: number, height?: number): Promise<string | null> {
  if (!img || !img.bytes.length) return null
  if (img.mime === "image/png" || img.mime === "image/jpeg") return bytesToDataUrl(img.bytes, img.mime)
  return metafileToSvgDataUrl(img.bytes, img.mime === "image/x-emf" ? "emf" : "wmf", width, height)
}

const METAFILE_DATA_URL = /^data:image\/(x-wmf|wmf|x-emf|emf|x-msmetafile|x-ms-wmf|x-ms-emf)(;[^,]*)?;base64,/i

function dataUrlToBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(",") + 1))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function isLocalSrc(src: string): boolean {
  return !src || /^(file:|cid:|blob:|ms-appx|webkit-fake-url)/i.test(src) || !/^(https?:|data:)/i.test(src)
}


function mathSpan(doc: Document, latex: string, display: boolean): Element {
  const span = doc.createElement("span")
  span.setAttribute("data-math", wrapMath(display ? latex : displayStyle(latex), display))
  return span
}

function replaceRenderedMath(doc: Document, stats: RichPasteStats) {
  // KaTeX / MathJax output: swap the whole rendered block for its source
  doc.querySelectorAll(".katex-display, .katex, mjx-container, .MathJax, .MathJax_Display").forEach((el) => {
    if (!el.isConnected) return
    const math = el.querySelector("math")
    if (!math) return
    const { latex, display } = mathmlToLatex(math)
    if (!latex) return
    const isDisplay = display || el.classList.contains("katex-display") || el.getAttribute("display") === "true"
    el.replaceWith(mathSpan(doc, latex, isDisplay))
    stats.equations++
  })
  doc.querySelectorAll("math").forEach((math) => {
    const { latex, display } = mathmlToLatex(math)
    if (!latex) return
    math.replaceWith(mathSpan(doc, latex, display))
    stats.equations++
  })
  // Wikipedia-style fallback images carry the TeX in alt text
  doc.querySelectorAll("img.mwe-math-fallback-image-inline, img.mwe-math-fallback-image-display, img[class*='tex']").forEach((img) => {
    const alt = img.getAttribute("alt")?.replace(/^\{\\displaystyle\s*([\s\S]*)\}$/, "$1")
    if (!alt) return
    img.replaceWith(mathSpan(doc, alt, img.className.includes("display")))
    stats.equations++
  })
}

/**
 * Some editors (e.g. WordCraft) copy Word's "(A) (B) (C)…" answer lists as a
 * bare <ol>, losing the letter format, so they show as 1. 2. 3. When the rest
 * of the pasted content writes its options as "(A) …" or "A. …", short
 * 2–5 item lists get the same lettering back.
 */
function restoreOptionLists(doc: Document) {
  const lines = Array.from(doc.querySelectorAll("p, li, td")).map((el) => (el.textContent ?? "").replace(/\u00a0/g, " ").trim())
  const paren = lines.filter((l) => /^\([A-E]\)\s/.test(l)).length
  const dot = lines.filter((l) => /^[A-E]\.\s/.test(l)).length
  if (paren + dot < 2) return
  const label = (i: number) => {
    const letter = String.fromCharCode(65 + i)
    return paren >= dot ? `(${letter})` : `${letter}.`
  }
  doc.querySelectorAll("ol").forEach((ol) => {
    const items = Array.from(ol.children).filter((c) => c.localName === "li")
    if (items.length < 2 || items.length > 5 || ol.getAttribute("type") === "1") return
    if (items.some((li) => (li.textContent ?? "").length > 200 || li.querySelector("ol, ul, table"))) return
    const frag = doc.createDocumentFragment()
    items.forEach((li, i) => {
      const p = doc.createElement("p")
      p.append(`${label(i)} `)
      while (li.firstChild) p.appendChild(li.firstChild)
      frag.appendChild(p)
    })
    ol.replaceWith(frag)
  })
}

/** Converts clipboard HTML (+ optional RTF) to clean editor HTML. */
export async function convertRichHtml(rawHtml: string, rtf = ""): Promise<RichPasteResult> {
  const source = detectSource(rawHtml)
  const stats: RichPasteStats = { equations: 0, images: 0, missing: 0, source }
  const { html, omml } = prepareOfficeHtml(rawHtml)
  const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html")

  // Word equations (OMML)
  doc.querySelectorAll("span[data-omml]").forEach((span) => {
    const xml = omml[Number(span.getAttribute("data-omml"))] ?? ""
    const res = ommlXmlToLatex(xml)
    if (res?.latex) {
      span.replaceWith(mathSpan(doc, res.latex, res.display))
      stats.equations++
    } else span.remove()
  })

  replaceRenderedMath(doc, stats)
  restoreOptionLists(doc)

  // Inline WMF/EMF pictures (WordCraft, LibreOffice…): browsers can't show
  // them. MathType previews carry the equation itself, so they become LaTeX;
  // other drawings are converted to SVG.
  await Promise.all(
    Array.from(doc.querySelectorAll("img")).map(async (img) => {
      const src = img.getAttribute("src") ?? ""
      const m = src.match(METAFILE_DATA_URL)
      if (!m) return
      const bytes = dataUrlToBytes(src)
      const latex = metafileEquationToLatex(bytes)
      if (latex) {
        img.replaceWith(mathSpan(doc, latex, false))
        stats.equations++
        return
      }
      const w = Number(img.getAttribute("width")) || undefined
      const h = Number(img.getAttribute("height")) || undefined
      const svg = await metafileToSvgDataUrl(bytes, /emf/i.test(m[1]!) ? "emf" : "wmf", w, h)
      if (svg) img.setAttribute("src", svg)
      else {
        stats.missing++
        const mark = doc.createElement("mark")
        mark.textContent = "[gambar tidak terbaca]"
        img.replaceWith(mark)
      }
    })
  )

  // Pictures & MathType objects: Word's HTML points at local temp files, the
  // real data is in the RTF flavour, in the same order.
  const imgs = Array.from(doc.querySelectorAll("img"))
  const localImgs = imgs.filter((img) => isLocalSrc(img.getAttribute("src") ?? ""))
  let rtfItems: RtfItem[] = []
  if (localImgs.length && rtf) {
    try {
      rtfItems = extractRtfItems(rtf)
    } catch {
      rtfItems = []
    }
  }
  await Promise.all(
    localImgs.map(async (img, i) => {
      const item = rtfItems[i]
      const w = Number(img.getAttribute("width")) || undefined
      const h = Number(img.getAttribute("height")) || undefined
      if (item?.type === "equation" && item.latex) {
        img.replaceWith(mathSpan(doc, item.latex, false))
        stats.equations++
        return
      }
      const src = item ? await rtfImageToSrc(item.image, w, h) : null
      if (src) {
        img.setAttribute("src", src)
        stats.images++
        return
      }
      stats.missing++
      const mark = doc.createElement("mark")
      mark.textContent = item?.type === "equation" ? "[rumus tidak terbaca]" : "[gambar tidak terbaca]"
      img.replaceWith(mark)
    })
  )
  stats.images += imgs.length - localImgs.length

  const out = prettify(serializeChildren(doc.body, { symbol: false, pre: false }))
  return { html: out, stats }
}

// ─── Plain text (PDF viewers, e-mail, chat) ──────────────────────────────────

const LIST_LINE = /^\s*(\(?[A-Ea-e]\)|\(?[A-Ea-e]\.|\d+[.)]|[-•●▪◦–]\s)/

/**
 * Plain text → HTML. Hard-wrapped lines (typical when copying from a PDF) are
 * joined back into sentences; blank lines become paragraphs; answer options
 * like "(A)", "a." and numbered lines keep their own line.
 */
export function convertPlainText(text: string): RichPasteResult {
  const clean = normalizeText(text).replace(/\r\n?/g, "\n")
  const paragraphs = clean.split(/\n[ \t]*\n+/)
  const blocks = paragraphs
    .map((para) => {
      const lines = para.split("\n").map((l) => l.trim()).filter(Boolean)
      const merged: string[] = []
      for (const line of lines) {
        const prev = merged[merged.length - 1]
        const joinable =
          prev !== undefined &&
          !LIST_LINE.test(line) &&
          !/[.:?!;]$/.test(prev) &&
          /^[a-z0-9(]/.test(line) &&
          prev.length > 40
        if (joinable) merged[merged.length - 1] = prev.replace(/-$/, "") + (prev.endsWith("-") ? "" : " ") + line
        else merged.push(line)
      }
      return merged.map(escapeHtml).join("<br />\n")
    })
    .filter(Boolean)
    .map((b) => `<p>${b}</p>`)
  return { html: blocks.join("\n"), stats: { equations: 0, images: 0, missing: 0, source: "pdf" } }
}

// ─── Clipboard entry point ───────────────────────────────────────────────────

export interface ClipboardPayload {
  html: string
  rtf: string
  text: string
}

/**
 * Reads everything we need from a clipboard event. Call it synchronously
 * inside the paste handler: the data is gone once the event returns.
 */
export function readClipboard(data: DataTransfer): ClipboardPayload {
  return {
    html: data.getData("text/html"),
    rtf: data.getData("text/rtf") || data.getData("text/richtext"),
    text: data.getData("text/plain"),
  }
}

/** True when the HTML is only an image (e.g. "Copy image" in a browser). */
export function isImageOnlyHtml(html: string): boolean {
  const body = html.replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "")
  return /<img/i.test(body) && !body.replace(/<!--[\s\S]*?-->|<[^>]+>|&nbsp;|\s/g, "")
}

/**
 * Converts clipboard content to editor HTML, or returns `null` when the
 * default (plain-text) paste should happen, e.g. for HTML source or code.
 */
export async function convertClipboard({ html, rtf, text }: ClipboardPayload): Promise<RichPasteResult | null> {
  if (html && html.trim() && !looksLikeCode(html)) return convertRichHtml(html, rtf)
  if (!text) return null
  // Text that already is HTML (or a single line) is pasted as-is, only with
  // character fixes (Symbol-font glyphs, ligatures).
  if (/<\/?[a-z][\s\S]*>/i.test(text) || !text.includes("\n")) {
    const fixed = normalizeText(text)
    return fixed === text ? null : { html: fixed, stats: { equations: 0, images: 0, missing: 0, source: "text" } }
  }
  return convertPlainText(text)
}

/** A short Indonesian summary of what a paste/import converted. */
export function describeStats(stats: RichPasteStats): string {
  const from: Record<RichPasteStats["source"], string> = {
    word: "Word",
    wordcraft: "WordCraft",
    "google-docs": "Google Docs",
    libreoffice: "LibreOffice",
    web: "halaman web",
    pdf: "teks/PDF",
    text: "teks",
  }
  const parts: string[] = []
  if (stats.equations) parts.push(`${stats.equations} rumus`)
  if (stats.images) parts.push(`${stats.images} gambar`)
  let msg = `Ditempel dari ${from[stats.source]}`
  if (parts.length) msg += ` · ${parts.join(", ")} dikonversi`
  if (stats.missing) msg += ` · ${stats.missing} tidak terbaca (coba Import .docx)`
  return msg
}
