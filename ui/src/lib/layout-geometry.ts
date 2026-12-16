// Client rects and pointer positions include CSS zoom. Scroll offsets, layout
// dimensions and CSS positions use the unzoomed coordinate system.
export function layoutZoom(element: Element) {
  return element.currentCSSZoom || Number(element.ownerDocument.documentElement.style.zoom) || 1
}

export function layoutRect(element: Element) {
  const rect = element.getBoundingClientRect()
  const zoom = layoutZoom(element)
  return zoom === 1
    ? rect
    : new DOMRectReadOnly(rect.x / zoom, rect.y / zoom, rect.width / zoom, rect.height / zoom)
}
