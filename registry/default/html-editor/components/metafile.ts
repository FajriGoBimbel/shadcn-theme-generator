/**
 * Converts Windows metafiles (WMF / EMF) — the format Word uses for drawings
 * and equation previews — into SVG data URLs that browsers can display.
 * The renderer (rtf.js) is loaded lazily, only when a metafile shows up.
 */

type RendererCtor = new (buf: ArrayBuffer) => {
  render(info: Record<string, unknown>): SVGElement
}
interface MetafileLib {
  Renderer: RendererCtor
  loggingEnabled?: (on: boolean) => void
}

let emfLib: Promise<MetafileLib> | null = null
let wmfLib: Promise<MetafileLib> | null = null

function loadLib(kind: "emf" | "wmf"): Promise<MetafileLib> {
  const load = (p: Promise<unknown>) =>
    p.then((m) => {
      const mod = m as MetafileLib & { default?: MetafileLib }
      const lib = mod.Renderer ? mod : (mod.default as MetafileLib)
      lib.loggingEnabled?.(false)
      return lib
    })
  // rtf.js ships no types for its UMD bundles
  // @ts-expect-error -- untyped module
  if (kind === "emf") return (emfLib ??= load(import("rtf.js/dist/EMFJS.bundle.js")))
  // @ts-expect-error -- untyped module
  return (wmfLib ??= load(import("rtf.js/dist/WMFJS.bundle.js")))
}

const NUM = /-?\d+(?:\.\d+)?/g

/**
 * rtf.js draws in the metafile's logical units but sizes the viewBox in
 * device units, so drawings often come out clipped. Recompute the viewBox
 * from the actual geometry.
 */
function fitViewBox(svg: SVGElement) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let stroke = 0
  const add = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  const num = (el: Element, a: string) => Number(el.getAttribute(a) ?? NaN)

  svg.querySelectorAll("*").forEach((el) => {
    stroke = Math.max(stroke, Number(el.getAttribute("stroke-width") ?? 0) || 0)
    switch (el.tagName.toLowerCase()) {
      case "polygon":
      case "polyline": {
        const n = (el.getAttribute("points") ?? "").match(NUM)?.map(Number) ?? []
        for (let i = 0; i + 1 < n.length; i += 2) add(n[i]!, n[i + 1]!)
        break
      }
      case "line":
        add(num(el, "x1"), num(el, "y1"))
        add(num(el, "x2"), num(el, "y2"))
        break
      case "rect":
        add(num(el, "x"), num(el, "y"))
        add(num(el, "x") + num(el, "width"), num(el, "y") + num(el, "height"))
        break
      case "ellipse":
      case "circle": {
        const rx = num(el, "rx") || num(el, "r")
        const ry = num(el, "ry") || num(el, "r")
        add(num(el, "cx") - rx, num(el, "cy") - ry)
        add(num(el, "cx") + rx, num(el, "cy") + ry)
        break
      }
      case "path": {
        const n = (el.getAttribute("d") ?? "").match(NUM)?.map(Number) ?? []
        for (let i = 0; i + 1 < n.length; i += 2) add(n[i]!, n[i + 1]!)
        break
      }
      case "text": {
        const size = parseFloat(el.getAttribute("font-size") ?? "0") || 0
        const x = num(el, "x")
        const y = num(el, "y")
        add(x, y - size)
        add(x + size * (el.textContent?.length ?? 1) * 0.6, y + size * 0.3)
        break
      }
    }
  })
  if (!Number.isFinite(minX)) return

  const [, , vbW = 0, vbH = 0] = (svg.getAttribute("viewBox") ?? "").split(/\s+/).map(Number)
  const overflow = maxX > vbW * 1.05 || maxY > vbH * 1.05 || minX < -vbW * 0.05 || minY < -vbH * 0.05
  if (!overflow) return

  // Nested <svg> wrappers clip to the wrong box: flatten them into <g>.
  svg.querySelectorAll("svg").forEach((inner) => {
    const g = inner.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "g")
    while (inner.firstChild) g.appendChild(inner.firstChild)
    inner.replaceWith(g)
  })
  const pad = stroke / 2 + 1
  svg.setAttribute("viewBox", [minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2].join(" "))
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet")
}

function readEmfBounds(buf: ArrayBuffer) {
  const dv = new DataView(buf)
  const l = dv.getInt32(8, true)
  const t = dv.getInt32(12, true)
  const r = dv.getInt32(16, true)
  const b = dv.getInt32(20, true)
  return { w: Math.max(1, r - l), h: Math.max(1, b - t) }
}

function readWmfBounds(buf: ArrayBuffer) {
  const dv = new DataView(buf)
  // Aldus placeable header
  if (dv.getUint32(0, true) === 0x9ac6cdd7) {
    const l = dv.getInt16(6, true)
    const t = dv.getInt16(8, true)
    const r = dv.getInt16(10, true)
    const b = dv.getInt16(12, true)
    const inch = dv.getUint16(14, true) || 1440
    return { w: Math.max(1, r - l), h: Math.max(1, b - t), inch }
  }
  return { w: 1000, h: 1000, inch: 1440 }
}

/** Renders a WMF/EMF to an SVG data URL. `widthPx`/`heightPx` set the display size when known. */
export async function metafileToSvgDataUrl(
  bytes: Uint8Array,
  kind: "emf" | "wmf",
  widthPx?: number,
  heightPx?: number
): Promise<string | null> {
  try {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const lib = await loadLib(kind)
    let svg: SVGElement
    if (kind === "emf") {
      const { w, h } = readEmfBounds(buf)
      svg = new lib.Renderer(buf).render({
        width: `${widthPx ?? w}px`,
        height: `${heightPx ?? h}px`,
        wExt: w,
        hExt: h,
        xExt: w,
        yExt: h,
        mapMode: 8,
      })
    } else {
      const { w, h, inch } = readWmfBounds(buf)
      svg = new lib.Renderer(buf).render({
        width: `${widthPx ?? Math.round((w / inch) * 96)}px`,
        height: `${heightPx ?? Math.round((h / inch) * 96)}px`,
        xExt: w,
        yExt: h,
        mapMode: 8,
      })
    }
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg")
    fitViewBox(svg)
    const markup = new XMLSerializer().serializeToString(svg)
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(markup)))}`
  } catch {
    return null
  }
}
