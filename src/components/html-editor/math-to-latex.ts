/**
 * Shared helpers to turn math coming from Word / MathType / MathML into LaTeX
 * that KaTeX can render. Pure functions, no DOM required except where an
 * `Element` is passed in.
 */

// ─── Symbol font (Word `w:sym`, PDF private-use chars) → Unicode ─────────────

const SYMBOL_FONT =
  // 0x20 … 0x7E
  " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼"
const SYMBOL_FONT_HIGH =
  // 0xA0 … 0xFE
  "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ 〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭"

/** Maps a code from the legacy "Symbol" font (0x20–0xFE) to its Unicode character. */
export function symbolFontChar(code: number): string {
  const c = code >= 0xf000 ? code - 0xf000 : code
  if (c >= 0x20 && c <= 0x7e) return Array.from(SYMBOL_FONT)[c - 0x20] ?? String.fromCharCode(c)
  if (c >= 0xa0 && c <= 0xfe) return Array.from(SYMBOL_FONT_HIGH)[c - 0xa0] ?? ""
  return String.fromCharCode(c)
}

/** Replaces Symbol-font private-use characters (U+F020–U+F0FE) in a string. */
export function fixSymbolPrivateUse(text: string): string {
  return text.replace(/[-]/g, (ch) => symbolFontChar(ch.charCodeAt(0)))
}

/** Re-encodes text typed in the Symbol font (e.g. "a" → "α"). */
export function symbolFontText(text: string): string {
  let out = ""
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    out += (code >= 0x20 && code <= 0xfe) || (code >= 0xf020 && code <= 0xf0fe) ? symbolFontChar(code) : ch
  }
  return out
}

// ─── Unicode → LaTeX ─────────────────────────────────────────────────────────

const GREEK: Record<string, string> = {
  α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "varepsilon", ϵ: "epsilon", ζ: "zeta", η: "eta",
  θ: "theta", ϑ: "vartheta", ι: "iota", κ: "kappa", λ: "lambda", μ: "mu", µ: "mu", ν: "nu", ξ: "xi",
  π: "pi", ϖ: "varpi", ρ: "rho", ϱ: "varrho", σ: "sigma", ς: "varsigma", τ: "tau", υ: "upsilon",
  φ: "varphi", ϕ: "phi", χ: "chi", ψ: "psi", ω: "omega",
  Γ: "Gamma", Δ: "Delta", "∆": "Delta", Θ: "Theta", Λ: "Lambda", Ξ: "Xi", Π: "Pi", Σ: "Sigma",
  Υ: "Upsilon", Φ: "Phi", Ψ: "Psi", Ω: "Omega", "\u2126": "Omega",
}

const SYMBOLS: Record<string, string> = {
  "×": "\\times", "÷": "\\div", "±": "\\pm", "∓": "\\mp", "·": "\\cdot", "⋅": "\\cdot", "⸱": "\\cdot",
  "∙": "\\cdot", "•": "\\bullet", "−": "-", "–": "-", "∗": "*", "∘": "\\circ",
  "≤": "\\le", "≦": "\\le", "≥": "\\ge", "≧": "\\ge", "≠": "\\ne", "≈": "\\approx", "≡": "\\equiv",
  "≅": "\\cong", "∼": "\\sim", "≃": "\\simeq", "∝": "\\propto", "≪": "\\ll", "≫": "\\gg", "≜": "\\triangleq",
  "∞": "\\infty", "∂": "\\partial", "∇": "\\nabla", "∑": "\\sum", "∏": "\\prod", "∐": "\\coprod",
  "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint", "√": "\\surd",
  "→": "\\to", "←": "\\leftarrow", "↔": "\\leftrightarrow", "↑": "\\uparrow", "↓": "\\downarrow",
  "⇒": "\\Rightarrow", "⇐": "\\Leftarrow", "⇔": "\\Leftrightarrow", "⇌": "\\rightleftharpoons",
  "↦": "\\mapsto", "⟶": "\\longrightarrow", "⟹": "\\Longrightarrow",
  "∈": "\\in", "∉": "\\notin", "∋": "\\ni", "⊂": "\\subset", "⊃": "\\supset", "⊆": "\\subseteq",
  "⊇": "\\supseteq", "⊄": "\\not\\subset", "∪": "\\cup", "∩": "\\cap", "∖": "\\setminus", "∅": "\\emptyset",
  "∀": "\\forall", "∃": "\\exists", "∄": "\\nexists", "¬": "\\neg", "∧": "\\wedge", "∨": "\\vee",
  "⊕": "\\oplus", "⊗": "\\otimes", "⊤": "\\top", "⊥": "\\perp", "∴": "\\therefore", "∵": "\\because",
  "∠": "\\angle", "∡": "\\measuredangle", "∥": "\\parallel", "∦": "\\nparallel", "△": "\\triangle",
  "°": "^\\circ", "′": "'", "″": "''", "‴": "'''", "…": "\\ldots", "⋯": "\\cdots", "⋮": "\\vdots", "⋱": "\\ddots",
  "⌊": "\\lfloor", "⌋": "\\rfloor", "⌈": "\\lceil", "⌉": "\\rceil", "⟨": "\\langle", "⟩": "\\rangle",
  "〈": "\\langle", "〉": "\\rangle", "‖": "\\|",
  "ℝ": "\\mathbb{R}", "ℕ": "\\mathbb{N}", "ℤ": "\\mathbb{Z}", "ℚ": "\\mathbb{Q}", "ℂ": "\\mathbb{C}",
  "ℏ": "\\hbar", "ℓ": "\\ell", "Å": "\\text{Å}", "℃": "^\\circ\\text{C}", "℉": "^\\circ\\text{F}",
  "%": "\\%", "#": "\\#", "&": "\\&", $: "\\$", _: "\\_", "{": "\\{", "}": "\\}", "\\": "\\backslash ",
  "~": "\\sim", "^": "\\wedge", "\u00a0": "~",
  // spaces
  "\u2009": "\\,", "\u2002": "\\;", "\u2003": "\\quad", "\u200a": "\\,", "\u2005": "\\:", "\u200b": "",
}

/** Converts one character to LaTeX math. Returns commands with a trailing space when needed. */
export function charToLatex(ch: string): string {
  const greek = GREEK[ch]
  if (greek) return `\\${greek} `
  const sym = SYMBOLS[ch]
  if (sym !== undefined) return /[a-zA-Z]$/.test(sym) ? `${sym} ` : sym
  return ch
}

export function textToLatex(text: string): string {
  let out = ""
  for (const ch of text) out += charToLatex(ch)
  return out
}

/** Escapes text so it can live inside `\text{…}`. */
export function escapeLatexText(text: string): string {
  return text.replace(/[\\{}$&#%_^~]/g, (c) =>
    c === "\\" ? "\\textbackslash{}" : c === "~" ? "\\textasciitilde{}" : c === "^" ? "\\textasciicircum{}" : `\\${c}`
  )
}

export const KNOWN_FUNCTIONS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "coth",
  "log", "ln", "lg", "exp", "lim", "max", "min", "sup", "inf", "det", "deg", "dim", "gcd", "arg", "ker", "Pr",
])

export function functionName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ""
  return KNOWN_FUNCTIONS.has(trimmed) ? `\\${trimmed} ` : `\\operatorname{${trimmed}}`
}

/** Final tidy-up of generated LaTeX. */
export function tidyLatex(latex: string): string {
  return latex
    .replace(/(\d),(?=\d)/g, "$1{,}") // Indonesian decimal comma: 1,5 → 1{,}5 (no extra space)
    .replace(/(^|[^a-zA-Z\\])Rp(?=\s*[\d.])/g, "$1\\text{Rp}") // currency
    .replace(/[ \t]+/g, " ")
    .replace(/\s+([}^_)\]])/g, "$1")
    .replace(/\{\s+/g, "{")
    .trim()
}

/**
 * MathType draws fractions and big operators full-size even inside a line of
 * text; `\displaystyle` makes inline KaTeX match that look.
 */
export function inlineDisplayStyle(latex: string): string {
  return /\\(frac|sum|int|prod|lim|oint|iint)/.test(latex) && !latex.startsWith("\\displaystyle") ? `\\displaystyle ${latex}` : latex
}

/** Wraps LaTeX in delimiters for the HTML editor. */
export function wrapMath(latex: string, display = false): string {
  const tex = tidyLatex(latex)
  if (!tex) return ""
  return display ? `$$${tex}$$` : `$${tex}$`
}

// Fences used by \left … \right
export function fenceToLatex(ch: string, side: "left" | "right"): string {
  if (!ch) return "."
  const map: Record<string, string> = {
    "(": "(", ")": ")", "[": "[", "]": "]", "{": "\\{", "}": "\\}", "|": "|", "‖": "\\|",
    "⌊": "\\lfloor", "⌋": "\\rfloor", "⌈": "\\lceil", "⌉": "\\rceil", "⟨": "\\langle", "⟩": "\\rangle",
    "〈": "\\langle", "〉": "\\rangle", "⟦": "[\\![", "⟧": "]\\!]",
  }
  return map[ch] ?? (side === "left" ? "." : ".")
}

export function wrapGroup(s: string): string {
  return `{${s}}`
}

/** True when an attached script needs explicit braces around the base. */
export function scriptBase(base: string): string {
  const b = base.trim()
  if (!b) return "{}"
  return b
}

// ─── OMML (Office Math Markup Language) → LaTeX ──────────────────────────────

/** Local name without prefix (works with namespace-unaware XML parsers too). */
export function ln(el: Element): string {
  const n = el.localName || el.nodeName
  const i = n.indexOf(":")
  return i === -1 ? n : n.slice(i + 1)
}

/** All descendants with the given local name, in document order. */
export function findAll(root: Element | Document, name: string): Element[] {
  const out: Element[] = []
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      if (ln(c) === name) out.push(c)
      walk(c)
    }
  }
  walk(root.nodeType === 9 ? (root as Document).documentElement : (root as Element))
  if (root.nodeType === 9 && ln((root as Document).documentElement) === name) out.unshift((root as Document).documentElement)
  return out
}

function kids(el: Element, name?: string): Element[] {
  return Array.from(el.children).filter((c) => !name || ln(c) === name)
}
function kid(el: Element | null | undefined, name: string): Element | null {
  if (!el) return null
  return Array.from(el.children).find((c) => ln(c) === name) ?? null
}
function prop(el: Element, prName: string, name: string): string | null {
  const pr = kid(el, prName)
  const p = kid(pr, name)
  if (!p) return null
  return p.getAttribute("m:val") ?? p.getAttribute("val") ?? ""
}

const NARY_DEFAULT = "∫"
const ACCENTS: Record<string, string> = {
  "̂": "\\hat", "^": "\\hat", "̃": "\\tilde", "~": "\\tilde", "̄": "\\bar", "̅": "\\overline",
  "̇": "\\dot", "̈": "\\ddot", "⃗": "\\vec", "→": "\\vec", "̆": "\\breve",
  "̌": "\\check", "́": "\\acute", "̀": "\\grave", "⃖": "\\overleftarrow",
  "⃡": "\\overleftrightarrow", "⌢": "\\overgroup",
}

function ommlChildren(el: Element): string {
  return kids(el).map(ommlNode).join("")
}

function ommlRun(r: Element): string {
  const t = kids(r, "t").map((t) => t.textContent ?? "").join("")
  if (!t) return ""
  const sty = prop(r, "rPr", "sty")
  const isText = kid(kid(r, "rPr"), "nor") !== null
  if (isText) return `\\text{${escapeLatexText(t)}}`
  // Multi-letter runs in plain style that look like words → text
  if (sty === "p" && /^[A-Za-z]{2,}$/.test(t)) {
    return KNOWN_FUNCTIONS.has(t) ? `\\${t} ` : `\\text{${t}}`
  }
  return textToLatex(t)
}

export function ommlNode(el: Element): string {
  switch (ln(el)) {
    case "oMathPara":
      return kids(el, "oMath").map(ommlNode).join(" \\\\ ")
    case "oMath":
    case "e":
    case "num":
    case "den":
    case "sub":
    case "sup":
    case "deg":
    case "lim":
    case "fName":
    case "box":
      return ommlChildren(el)
    case "r":
      return ommlRun(el)
    case "f": {
      const type = prop(el, "fPr", "type")
      const num = ommlNode(kid(el, "num")!)
      const den = ommlNode(kid(el, "den")!)
      if (type === "lin") return `${num}/${den}`
      if (type === "noBar") return `\\genfrac{}{}{0pt}{}{${num}}{${den}}`
      return `\\frac{${num}}{${den}}`
    }
    case "sSup":
      return `{${ommlNode(kid(el, "e")!)}}^{${ommlNode(kid(el, "sup")!)}}`
    case "sSub":
      return `{${ommlNode(kid(el, "e")!)}}_{${ommlNode(kid(el, "sub")!)}}`
    case "sSubSup":
      return `{${ommlNode(kid(el, "e")!)}}_{${ommlNode(kid(el, "sub")!)}}^{${ommlNode(kid(el, "sup")!)}}`
    case "sPre":
      return `{}_{${ommlNode(kid(el, "sub")!)}}^{${ommlNode(kid(el, "sup")!)}}{${ommlNode(kid(el, "e")!)}}`
    case "rad": {
      const hide = prop(el, "radPr", "degHide")
      const deg = kid(el, "deg")
      const degTex = deg && hide !== "1" && hide !== "on" ? ommlNode(deg) : ""
      const body = ommlNode(kid(el, "e")!)
      return degTex ? `\\sqrt[${degTex}]{${body}}` : `\\sqrt{${body}}`
    }
    case "d": {
      const beg = prop(el, "dPr", "begChr")
      const end = prop(el, "dPr", "endChr")
      const sep = prop(el, "dPr", "sepChr") ?? "|"
      const parts = kids(el, "e").map(ommlNode)
      const l = fenceToLatex(beg ?? "(", "left")
      const r = fenceToLatex(end ?? ")", "right")
      return `\\left${l}${parts.join(textToLatex(sep))}\\right${r}`
    }
    case "nary": {
      const chr = prop(el, "naryPr", "chr") ?? NARY_DEFAULT
      const subHide = prop(el, "naryPr", "subHide") === "1"
      const supHide = prop(el, "naryPr", "supHide") === "1"
      const sub = kid(el, "sub")
      const sup = kid(el, "sup")
      let op = charToLatex(chr).trim()
      if (sub && !subHide && sub.children.length) op += `_{${ommlNode(sub)}}`
      if (sup && !supHide && sup.children.length) op += `^{${ommlNode(sup)}}`
      return `${op} ${ommlNode(kid(el, "e")!)}`
    }
    case "func": {
      const name = kid(el, "fName")
      const nameTex = name ? ommlNode(name) : ""
      const plain = name?.textContent?.trim() ?? ""
      const fn = /^[A-Za-z]+$/.test(plain) ? functionName(plain) : nameTex
      return `${fn}${ommlNode(kid(el, "e")!)}`
    }
    case "limLow": {
      const base = ommlNode(kid(el, "e")!)
      const lim = ommlNode(kid(el, "lim")!)
      return /^\\(lim|max|min|sup|inf)\s*$/.test(base.trim()) ? `${base.trim()}_{${lim}}` : `\\underset{${lim}}{${base}}`
    }
    case "limUpp":
      return `\\overset{${ommlNode(kid(el, "lim")!)}}{${ommlNode(kid(el, "e")!)}}`
    case "acc": {
      const chr = prop(el, "accPr", "chr") ?? "̂"
      const cmd = ACCENTS[chr] ?? "\\hat"
      return `${cmd}{${ommlNode(kid(el, "e")!)}}`
    }
    case "bar": {
      const pos = prop(el, "barPr", "pos")
      const body = ommlNode(kid(el, "e")!)
      return pos === "bot" ? `\\underline{${body}}` : `\\overline{${body}}`
    }
    case "groupChr": {
      const pos = prop(el, "groupChrPr", "pos")
      const body = ommlNode(kid(el, "e")!)
      return pos === "top" ? `\\overbrace{${body}}` : `\\underbrace{${body}}`
    }
    case "borderBox":
      return `\\boxed{${ommlNode(kid(el, "e")!)}}`
    case "eqArr":
      return `\\begin{aligned}${kids(el, "e").map(ommlNode).join(" \\\\ ")}\\end{aligned}`
    case "m": {
      const rows = kids(el, "mr").map((mr) => kids(mr, "e").map(ommlNode).join(" & "))
      return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`
    }
    case "phant":
      return ommlNode(kid(el, "e")!)
    // property / control elements carry no content
    case "rPr":
    case "ctrlPr":
    case "fPr":
    case "radPr":
    case "dPr":
    case "naryPr":
    case "funcPr":
    case "accPr":
    case "barPr":
    case "mPr":
    case "sSupPr":
    case "sSubPr":
    case "sSubSupPr":
    case "oMathParaPr":
    case "argPr":
      return ""
    default:
      return ommlChildren(el)
  }
}

const OMML_NS =
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

/** Parses an OMML XML fragment (as found in Word HTML or document.xml) to LaTeX. */
export function ommlXmlToLatex(xml: string): { latex: string; display: boolean } | null {
  const doc = new DOMParser().parseFromString(`<root ${OMML_NS}>${xml}</root>`, "application/xml")
  if (doc.getElementsByTagName("parsererror").length) return null
  const root = doc.documentElement
  const para = findAll(root, "oMathPara")[0]
  const target = para ?? findAll(root, "oMath")[0]
  if (!target) return null
  return { latex: tidyLatex(ommlNode(target)), display: Boolean(para) }
}

// ─── MathML → LaTeX ──────────────────────────────────────────────────────────

function mmlChildren(el: Element): string {
  return Array.from(el.children).map(mathmlNode).join("")
}

function mmlArg(el: Element | undefined): string {
  return el ? mathmlNode(el) : ""
}

export function mathmlNode(el: Element): string {
  const c = Array.from(el.children)
  switch (ln(el)) {
    case "math":
    case "mrow":
    case "mstyle":
    case "mpadded":
    case "mphantom":
    case "menclose":
      return mmlChildren(el)
    case "semantics":
      return c[0] ? mathmlNode(c[0]) : ""
    case "annotation":
    case "annotation-xml":
      return ""
    case "mi": {
      const t = el.textContent ?? ""
      if (t.length > 1 && /^[A-Za-z]+$/.test(t)) return functionName(t)
      return el.getAttribute("mathvariant") === "normal" && /^[A-Za-z]$/.test(t) ? `\\mathrm{${t}}` : textToLatex(t)
    }
    case "mn":
      return textToLatex(el.textContent ?? "")
    case "mo":
      return textToLatex((el.textContent ?? "").trim())
    case "mtext":
      return `\\text{${escapeLatexText(el.textContent ?? "")}}`
    case "mspace":
      return "\\,"
    case "mfrac":
      return el.getAttribute("bevelled") === "true"
        ? `${mmlArg(c[0])}/${mmlArg(c[1])}`
        : `\\frac{${mmlArg(c[0])}}{${mmlArg(c[1])}}`
    case "msqrt":
      return `\\sqrt{${mmlChildren(el)}}`
    case "mroot":
      return `\\sqrt[${mmlArg(c[1])}]{${mmlArg(c[0])}}`
    case "msup":
      return `{${mmlArg(c[0])}}^{${mmlArg(c[1])}}`
    case "msub":
      return `{${mmlArg(c[0])}}_{${mmlArg(c[1])}}`
    case "msubsup":
      return `{${mmlArg(c[0])}}_{${mmlArg(c[1])}}^{${mmlArg(c[2])}}`
    case "munder":
      return `\\underset{${mmlArg(c[1])}}{${mmlArg(c[0])}}`
    case "mover": {
      const acc = (c[1]?.textContent ?? "").trim()
      const cmd = ACCENTS[acc] ?? (acc === "¯" || acc === "‾" ? "\\overline" : acc === "→" ? "\\vec" : null)
      return cmd ? `${cmd}{${mmlArg(c[0])}}` : `\\overset{${mmlArg(c[1])}}{${mmlArg(c[0])}}`
    }
    case "munderover":
      return `${mmlArg(c[0]).trim()}_{${mmlArg(c[1])}}^{${mmlArg(c[2])}}`
    case "mfenced": {
      const open = el.getAttribute("open") ?? "("
      const close = el.getAttribute("close") ?? ")"
      const sep = el.getAttribute("separators") ?? ","
      return `\\left${fenceToLatex(open, "left")}${c.map(mathmlNode).join(sep.trim()[0] ?? ",")}\\right${fenceToLatex(close, "right")}`
    }
    case "mtable":
      return `\\begin{matrix}${c
        .map((tr) => Array.from(tr.children).map(mathmlNode).join(" & "))
        .join(" \\\\ ")}\\end{matrix}`
    case "mtr":
    case "mtd":
      return mmlChildren(el)
    default:
      return mmlChildren(el)
  }
}

/** Converts a `<math>` element to LaTeX, preferring an embedded TeX annotation. */
export function mathmlToLatex(math: Element): { latex: string; display: boolean } {
  const display = math.getAttribute("display") === "block"
  const ann = Array.from(math.getElementsByTagName("annotation")).find((a) =>
    /tex/i.test(a.getAttribute("encoding") ?? "")
  )
  if (ann?.textContent?.trim()) return { latex: ann.textContent.trim(), display }
  return { latex: tidyLatex(mathmlNode(math)), display }
}
