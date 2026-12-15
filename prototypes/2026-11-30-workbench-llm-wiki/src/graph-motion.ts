import type { Point } from './graph-layout'
import type { Scene } from './graph-model'
import type { Viewport } from './graph-paint'

type Positions = Map<string, Point>
type Frame = { positions: Positions; view: Viewport }
const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// Keep the simulation cache immutable during transitions. An interruption starts
// from the last painted frame, even if the previous layout was still in flight.
export function graphMotion() {
  let current: Frame | undefined, origin: Frame | undefined, goal: Frame | undefined
  let started = 0,
    duration = 0,
    pulse = 0,
    selection = '',
    routeStart = -Infinity
  let priorFocus = '',
    focusStart = 0,
    priorDim = 0,
    dim = 0
  let anchors = new Map<string, Point>()
  function sample(scene: Scene, positions: Positions, view: Viewport, enabled: boolean, direct: boolean, now: number) {
    const changed = goal?.positions !== positions
    if (changed || !goal || view.x !== goal.view.x || view.y !== goal.view.y || view.scale !== goal.view.scale) {
      goal = { positions, view: { ...view } }
      origin = current
      if (!origin && enabled && !direct && positions.size <= 220 && positions.size > 1) {
        const center = [...positions.values()].reduce(
          (p, n) => ({ x: p.x + n.x / positions.size, y: p.y + n.y / positions.size }),
          { x: 0, y: 0 },
        )
        origin = {
          positions,
          view: {
            x: view.x + center.x * view.scale * 0.16,
            y: view.y + center.y * view.scale * 0.16,
            scale: view.scale * 0.84,
          },
        }
      }
      started = now
      duration = changed ? 420 : 280
      anchors = new Map()
      if (origin && changed) {
        for (const link of scene.edges) {
          for (const [id, from] of [
            [link.b, link.a],
            [link.a, link.b],
          ]) {
            const point = origin.positions.get(from)
            if (point && !origin.positions.has(id) && !anchors.has(id)) anchors.set(id, point)
          }
        }
      }
    }
    if (!enabled || direct || positions.size > 220 || now - started >= duration) origin = undefined
    if (!origin) {
      current = goal
      return { ...goal, progress: 1 }
    }
    const t = ease((now - started) / duration)
    const v = origin.view
    const points: Positions = new Map()
    const camera = { x: mix(v.x, view.x, t), y: mix(v.y, view.y, t), scale: mix(v.scale, view.scale, t) }
    // Interpolate screen positions so a simultaneous zoom cannot overshoot the target.
    const ratio = (t * view.scale) / camera.scale
    for (const [id, to] of positions) {
      const from = origin.positions.get(id) ?? anchors.get(id) ?? to
      points.set(id, { x: mix(from.x, to.x, ratio), y: mix(from.y, to.y, ratio) })
    }
    current = { positions: points, view: camera }
    return { ...current, progress: t }
  }
  function emphasis(key: string, id: string, enabled: boolean, now: number) {
    if (priorFocus !== key) {
      priorFocus = key
      focusStart = now
      priorDim = dim
    }
    if (selection !== id) {
      selection = id
      pulse = now
    }
    const highlight = enabled ? ease((now - focusStart) / 165) : 1
    dim = mix(priorDim, key ? 1 : 0, highlight)
    const ring = enabled && id ? Math.min(1, (now - pulse) / 460) : 1
    const elapsed = enabled ? now - routeStart : Infinity
    return { highlight, dim, ring, elapsed }
  }
  return {
    sample,
    emphasis,
    replay() {
      routeStart = performance.now()
    },
    reset() {
      origin = undefined
      routeStart = -Infinity
    },
  }
}
export type Emphasis = ReturnType<ReturnType<typeof graphMotion>['emphasis']>
