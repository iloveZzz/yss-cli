// Preserve the original 60 Hz damping across ProMotion and delayed frames.
// A fresh follow starts with one nominal frame, never time spent reading history.
export function followStep(remaining: number, fraction: number, now: number, previous?: number) {
  const frames = previous === undefined ? 1 : (now - previous) / (1000 / 60)
  return Math.max(1.2, remaining * (1 - (1 - fraction) ** frames))
}
