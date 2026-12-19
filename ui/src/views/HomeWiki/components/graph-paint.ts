import type { Emphasis } from './graph-motion'
import type { Point } from './graph-layout'
import type { Scene, Settings, Doc } from './graph-model'
export type Viewport = Point & { scale: number }
type Box = { x: number; y: number; w: number; h: number }
type Hit = { id: string; edge: boolean; x: number; y: number; r: number; labelWidth?: number; path?: Path2D }
class Grid<T> {
  cells = new Map<number, T[]>()
  visit(b: Box, fn: (items: T[]) => boolean) {
    for (let x = Math.floor(b.x / 64); x <= Math.floor((b.x + b.w) / 64); x++)
      for (let y = Math.floor(b.y / 64); y <= Math.floor((b.y + b.h) / 64); y++) {
        const key = x * 100000 + y
        let list = this.cells.get(key)
        if (!list) {
          list = []
          this.cells.set(key, list)
        }
        if (fn(list)) return true
      }
    return false
  }
  add(b: Box, value: T) {
    this.visit(b, (items) => {
      items.push(value)
      return false
    })
  }
}
const colors = {
  home: '#4f46e5',
  page: '#64748b',
  directory: '#64748b',
  local: '#0d9488',
  bound: '#8b5cf6',
  web: '#0891b2',
  binding: '#d97706',
}
export function paint(
  canvas: HTMLCanvasElement,
  scene: Scene,
  positions: Map<string, Point>,
  view: Viewport,
  opt: Settings,
  radii: Map<string, number>,
  isolated: Set<string>,
  focus: string,
  edge: string,
  path: Set<string>,
  tree: boolean,
  pins: Set<string>,
  moving: boolean,
  fx: Emphasis,
  selectedId: string,
  progress: number,
) {
  const css = getComputedStyle(canvas)
  const root = document.documentElement
  const tinted = root.hasAttribute('data-tinted')
  const dark = root.dataset.scheme === 'dark'
  const palette = new Map<string, string>()
  function tone(role: string, original: string) {
    if (!tinted) return original
    if (!palette.has(role)) palette.set(role, css.getPropertyValue('--ap-' + role).trim())
    return palette.get(role) || original
  }
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = Math.min(devicePixelRatio * (Number(css.getPropertyValue('--ap-scale')) || 1), 3)
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }
  const c = canvas.getContext('2d')!
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  c.clearRect(0, 0, w, h)
  const hits = new Grid<Hit>(),
    occupied = new Grid<Box>(),
    near = new Set<string>(),
    route = new Set<string>()
  const pts = new Map<string, Point & { r: number }>()
  const s = view.scale,
    k = (Math.max(0.28, Math.min(1.5, Math.sqrt(s))) * opt.size) / 100
  const steps = new Map([...path].map((id, i) => [id, i]))
  for (const n of scene.nodes) {
    const p = positions.get(n.id)
    if (p)
      pts.set(n.id, {
        x: p.x * s + view.x,
        y: p.y * s + view.y,
        r: radii.get(n.id)! * k + (focus === n.id ? 3 * fx.highlight : 0),
      })
  }
  const lines = scene.edges
    .map((e) => {
      const onPath = path.size && e.records.some((r) => path.has(r.id))
      const selected = edge && e.records.some((r) => r.id === edge)
      const direct = !edge && !path.size && (e.a === focus || e.b === focus)
      if (onPath) {
        route.add(e.a)
        route.add(e.b)
      }
      if (selected || direct) {
        near.add(e.a)
        near.add(e.b)
      }
      return { e, strong: onPath ? 3 : selected ? 2 : direct ? 1 : 0 }
    })
    .sort((a, b) => a.strong - b.strong)
  const duration = Math.min(360, 2880 / Math.max(1, steps.size))
  const light = (fx.elapsed - 280) / duration
  const strength = opt.strength / 100
  // Keep fine, unfocused edges visible on dark surfaces while preserving the slider range.
  const base = dark ? 1 - (1 - strength) ** 2 : strength
  for (const { e, strong } of lines) {
    const a = pts.get(e.a),
      b = pts.get(e.b)
    if (!a || !b) continue
    const x = Math.min(a.x, b.x),
      y = Math.min(a.y, b.y),
      right = Math.max(a.x, b.x),
      bottom = Math.max(a.y, b.y)
    if (right < 0 || bottom < 0 || x > w || y > h) continue
    const arrow = !e.tree && (strong || tree || opt.arrows === '始终')
    const step = strong === 3 ? e.records.find((r) => path.has(r.id)) : undefined
    const reverse = arrow && !step && e.records.find((r) => r.a === e.b)
    c.strokeStyle = c.fillStyle = strong ? tone('link', '#2563eb') : tone('dim', '#526889')
    c.lineWidth =
      strong === 3
        ? edge && e.records.some((r) => r.id === edge)
          ? 4
          : 2.5
        : strong === 2
          ? 2
          : strong
            ? 0.9 + 0.85 * fx.highlight
            : e.tree
              ? 1
              : dark ? 1 : 0.8
    const idle = e.tree ? 0.35 : base
    c.globalAlpha = step
      ? light >= steps.get(step.id)!
        ? 1
        : 0.32
      : strong
        ? idle + (0.83 - idle) * fx.highlight
        : idle * (1 - 0.76 * fx.dim)
    c.setLineDash(e.tree ? [4, 4] : [])
    function stroke(from: typeof a, to: typeof b, id: string) {
      if (!from || !to) return
      const angle = Math.atan2(to.y - from.y, to.x - from.x)
      const bend = reverse ? 12 : tree && !e.tree ? 30 : 0
      const cx = (from.x + to.x) / 2 - Math.sin(angle) * bend,
        cy = (from.y + to.y) / 2 + Math.cos(angle) * bend
      const dir = Math.atan2(to.y - cy, to.x - cx)
      const end = tree ? Math.min((91 * s) / Math.abs(Math.cos(dir)), (17 * s) / Math.abs(Math.sin(dir))) : to.r + 1
      const ex = to.x - end * Math.cos(dir),
        ey = to.y - end * Math.sin(dir)
      const line = new Path2D()
      line.moveTo(from.x, from.y)
      if (e.tree) {
        line.lineTo(cx, from.y)
        line.lineTo(cx, to.y)
        line.lineTo(to.x, to.y)
      } else if (bend) line.quadraticCurveTo(cx, cy, ex, ey)
      else line.lineTo(ex, ey)
      c.stroke(line)
      if (arrow) {
        c.beginPath()
        c.moveTo(ex, ey)
        for (const t of [dir - 0.48, dir + 0.48]) c.lineTo(ex - 7 * Math.cos(t), ey - 7 * Math.sin(t))
        c.fill()
      }
      // A single pass follows the actual citation direction even on a reverse traversal.
      if (step) {
        const t = light - steps.get(step.id)!
        if (t >= 0 && t <= 1) {
          c.save()
          c.beginPath()
          c.arc(from.x + (ex - from.x) * t, from.y + (ey - from.y) * t, 4.5, 0, Math.PI * 2)
          c.fillStyle = tone('link', '#1357ea')
          c.strokeStyle = 'white'
          c.lineWidth = 2
          c.fill()
          c.stroke()
          c.restore()
        }
      }
      const hit = { id, edge: true, x, y, r: 0, path: line }
      const len = Math.ceil(Math.max(right - x, bottom - y) / 48) || 1
      if (!bend && !e.tree && len < 80) {
        for (let i = 0; i <= len; i++)
          hits.add(
            {
              x: from.x + ((to.x - from.x) * i) / len - 28,
              y: from.y + ((to.y - from.y) * i) / len - 28,
              w: 56,
              h: 56,
            },
            hit,
          )
      } else {
        const left = Math.max(0, x - 36),
          top = Math.max(0, y - 36)
        hits.add({ x: left, y: top, w: Math.min(w, right + 36) - left, h: Math.min(h, bottom + 36) - top }, hit)
      }
    }
    if (step && step.a === e.b) stroke(b, a, step.id)
    else stroke(a, b, step?.id ?? e.id)
    if (reverse) stroke(b, a, reverse.id)
  }
  c.setLineDash([])
  c.globalAlpha = 1
  // Keep labels clear of the floating summary and zoom controls.
  for (const box of [
    { x: 0, y: h - (w < 740 ? 80 : 45), w: Math.min(w, 240), h: 42 },
    { x: w - 200, y: h - 52, w: 200, h: 52 },
  ])
    occupied.add(box, box)
  const labels: { n: Doc; p: Point & { r: number }; priority: number }[] = []
  const hitRadius = matchMedia('(pointer:coarse)').matches ? 22 : 12
  if (!tree)
    for (const n of scene.nodes) {
      const p = pts.get(n.id)
      if (!p) continue
      const { x, y, r } = p
      if (x < -r || x > w + r || y < -r || y > h + r) continue
      const priority =
        focus === n.id
          ? 5
          : scene.levels.get(n.id) === 0
            ? 4
            : route.has(n.id)
              ? 4
              : near.has(n.id)
                ? 3
                : n.kind === 'home' || radii.get(n.id)! >= 11
                  ? 2
                  : 1
      if (priority >= 4 || n.id === selectedId) {
        c.save()
        c.fillStyle = tone('link', '#3175ef')
        c.globalAlpha = 0.13 * fx.highlight
        c.beginPath()
        c.arc(x, y, r + 8, 0, Math.PI * 2)
        c.fill()
        if (n.id === selectedId && fx.ring < 1) {
          c.globalAlpha = 0.65 * (1 - fx.ring)
          c.lineWidth = 2
          c.strokeStyle = tone('link', '#3073ff')
          c.beginPath()
          c.arc(x, y, r + 4 + 24 * fx.ring, 0, Math.PI * 2)
          c.stroke()
        }
        c.restore()
      }
      c.globalAlpha = priority < 3 ? 1 - 0.76 * fx.dim : 1
      c.beginPath()
      c.arc(x, y, r, 0, Math.PI * 2)
      const nodeColor = n.kind === 'home' ? tone('purple', colors.home) : colors[n.kind]
      c.strokeStyle = c.fillStyle =
        priority >= 4 ? tone('link', '#2563eb') : priority === 3 ? tone('link', '#3b82f6') : isolated.has(n.id) ? tone('dim', '#64748b') : nodeColor
      if (n.kind !== 'binding') c.fill()
      // Keep the home node recognizable when selection overrides its color.
      if (n.kind === 'home' && r >= 4) {
        c.fillStyle = tone('bg', '#fff')
        c.beginPath()
        c.arc(x, y, r * 0.38, 0, Math.PI * 2)
        c.fill()
      }
      if (priority >= 4 || pins.has(n.id) || n.kind === 'binding' || isolated.has(n.id)) {
        c.lineWidth = 1.6
        c.beginPath()
        c.arc(x, y, r + 3, 0, Math.PI * 2)
        c.stroke()
      }
      const box = { x: x - r - 3, y: y - r - 3, w: 2 * r + 6, h: 2 * r + 6 }
      occupied.add(box, box)
      const target = Math.max(r, hitRadius)
      hits.add(
        { x: x - target, y: y - target, w: 2 * target, h: 2 * target },
        { id: n.id, x, y, r: target, edge: false },
      )
      if (
        priority >= 3 ||
        (!moving && opt.density !== '仅聚焦' && (opt.density === '更多' || s >= 0.6 || priority === 2))
      )
        labels.push({ n, p, priority })
    }
  c.textBaseline = 'middle'
  c.textAlign = 'center'
  labels.sort((a, b) => b.priority - a.priority || b.p.r - a.p.r)
  for (const { p, n, priority } of labels) {
    const { x, y, r } = p
    const size = priority === 5 ? 14 : priority > 1 ? 13 : 12
    c.font = (priority > 1 ? '550 ' : '400 ') + size + 'px ' + css.fontFamily
    const limit = Math.min(w - 20, s > 1.5 ? 300 : 180)
    let text = n.title
    if (c.measureText(text).width > limit) {
      let l = 0,
        h = text.length
      while (h - l > 1) {
        const mid = (h + l) >> 1
        if (c.measureText(text.slice(0, mid) + '…').width > limit) h = mid
        else l = mid
      }
      text = text.slice(0, l) + '…'
    }
    const width = Math.ceil(c.measureText(text).width) + 8
    const dx = r + 6 + width / 2,
      dy = r + 15
    for (const [u, v] of [
      [x, y + dy],
      [x, y - dy],
      [x + dx, y],
      [x - dx, y],
    ]) {
      const box = { x: u - width / 2, y: v - 10, w: width, h: 20 }
      if (box.x < 2 || box.y < 1 || box.x + width > w - 2 || v + 10 > h) continue
      if (
        occupied.visit(box, (items) =>
          items.some((o) => o.x < box.x + width && o.x + o.w > box.x && o.y < v + 10 && o.y + o.h > box.y),
        )
      )
        continue
      occupied.add(box, box)
      c.globalAlpha =
        (priority < 3 ? 1 - 0.68 * fx.dim : 1) * (progress < 1 && priority < 4 ? 0.42 + 0.58 * progress : 1)
      c.strokeStyle = tone('bg', '#ffffffed')
      c.lineWidth = 4
      c.strokeText(text, u, v)
      c.fillStyle = priority >= 3 ? tone('link', '#1d4ed8') : tone('ink', '#293954')
      c.fillText(text, u, v)
      hits.add(box, { x: u, y: v, r: 0, labelWidth: width / 2, id: n.id, edge: false })
      break
    }
  }
  c.globalAlpha = 1
  return (x: number, y: number) => {
    let found: Hit | undefined,
      dist = Infinity
    c.lineWidth = 10
    hits.visit({ x, y, w: 0, h: 0 }, (items) => {
      for (let i = items.length - 1; i >= 0; i--) {
        const hit = items[i]
        if (hit.path) {
          if (!found && c.isPointInStroke(hit.path, x * dpr, y * dpr)) found = hit
        } else {
          const d = Math.hypot(x - hit.x, y - hit.y)
          if (
            d < dist &&
            (hit.r ? d <= hit.r : Math.abs(y - hit.y) < 10 && Math.abs(x - hit.x) < (hit.labelWidth ?? 12))
          ) {
            found = hit
            dist = d
          }
        }
      }
      return false
    })
    return found
  }
}
