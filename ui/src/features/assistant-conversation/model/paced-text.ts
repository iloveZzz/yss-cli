// Smooth arrival-paced text reveal state machine.
// Breaks English/Latin on word boundaries (holding partial words until complete)
// and CJK/spaceless scripts on single characters for natural reading rhythm.

const SPACELESS_SCRIPT_CHAR = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u
const FADE_WORD_TOKEN = /\s+|[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]{1,3}|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]+/gu

export interface FadeWordToken {
  key: number
  text: string
}

/**
 * Split a trailing newly-revealed slice into stable offset-keyed word/character
 * tokens so only freshly mounted tokens animate in while earlier text stays plain.
 */
export function splitFadeTailTokens(text: string, tailLength: number): {
  stable: string
  tokens: FadeWordToken[]
} {
  const clamped = Math.min(text.length, Math.max(0, Math.floor(tailLength)))
  if (clamped <= 0) return { stable: text, tokens: [] }
  const splitAt = text.length - clamped
  const stable = text.slice(0, splitAt)
  const tail = text.slice(splitAt)
  const tokens: FadeWordToken[] = []
  for (const match of tail.matchAll(FADE_WORD_TOKEN)) {
    const value = match[0]
    if (!value) continue
    tokens.push({ key: splitAt + (match.index ?? 0), text: value })
  }
  return { stable, tokens }
}

export const DEFAULT_REVEAL_DELAY_MS = 260
export const FAST_DRAIN_DELAY_MS = 110
export const BACKLOG_ACCEL_THRESHOLD = 360
export const WORD_FADE_WINDOW_MS = 280
export const MAX_FADE_TAIL_CHARS = 900

export interface TextArrival {
  from: number
  to: number
  at: number
}

export interface PacedTextState {
  source: string
  shown: number
  arrivals: TextArrival[]
}

export function isSpacelessScriptChar(char: string): boolean {
  return SPACELESS_SCRIPT_CHAR.test(char)
}

function isWordBoundaryChar(char: string): boolean {
  return /\s/.test(char) || isSpacelessScriptChar(char)
}

/**
 * Snap a fractional character cursor to a clean word/character boundary so Latin
 * words never flicker half-typed while CJK characters flow smoothly one by one.
 */
export function snapPacedEnd(text: string, position: number, holdPartialWord: boolean): number {
  const index = Math.floor(position)
  if (index <= 0) return 0
  if (index >= text.length) return text.length

  // Avoid splitting UTF-16 surrogate pairs (e.g. emoji).
  let cursor = index
  const code = text.charCodeAt(cursor - 1)
  if (code >= 0xd800 && code <= 0xdbff && cursor < text.length) {
    cursor += 1
  }

  let end = cursor
  while (end < text.length && !isWordBoundaryChar(text[end]!)) {
    end += 1
  }

  if (end < text.length || !holdPartialWord) {
    return end
  }

  let start = cursor
  while (start > 0 && !isWordBoundaryChar(text[start - 1]!)) {
    start -= 1
  }
  return start
}

/**
 * Create an initial reveal state. Text already present on mount is shown
 * immediately with no artificial replay animation.
 */
export function createPacedTextState(initialSource: string): PacedTextState {
  return {
    source: initialSource,
    shown: initialSource.length,
    arrivals: [],
  }
}

/**
 * Record newly received text. If the source was replaced rather than appended
 * (e.g. snapshot correction or new turn), reset cleanly without glitching.
 */
export function arrivePacedText(
  previous: PacedTextState,
  nextSource: string,
  now: number,
  streaming: boolean,
): PacedTextState {
  if (nextSource === previous.source) return previous

  if (!streaming) {
    if (nextSource.startsWith(previous.source) && previous.shown < previous.source.length) {
      // Allow remaining buffered tail to drain smoothly rather than snapping abruptly.
      return {
        ...previous,
        source: nextSource,
        arrivals: nextSource.length > previous.source.length
          ? [...previous.arrivals, { from: previous.source.length, to: nextSource.length, at: now }]
          : previous.arrivals,
      }
    }
    return { source: nextSource, shown: nextSource.length, arrivals: [] }
  }

  if (!nextSource.startsWith(previous.source)) {
    // Source changed non-monotonically (e.g. authoritative reconciliation).
    return { source: nextSource, shown: nextSource.length, arrivals: [] }
  }

  const deltaFrom = previous.source.length
  const deltaTo = nextSource.length
  const last = previous.arrivals.at(-1)
  // Coalesce rapid micro-chunks arriving within 16ms into one arrival entry.
  if (last && now - last.at <= 16) {
    const merged = previous.arrivals.slice(0, -1)
    merged.push({ from: last.from, to: deltaTo, at: last.at })
    return { ...previous, source: nextSource, arrivals: merged }
  }

  return {
    ...previous,
    source: nextSource,
    arrivals: [...previous.arrivals, { from: deltaFrom, to: deltaTo, at: now }],
  }
}

/**
 * Advance visible character count according to arrival timestamps and backlog pressure.
 */
export function advancePacedText(
  previous: PacedTextState,
  now: number,
  options: { streaming: boolean; revealDelayMs?: number } = { streaming: true },
): PacedTextState {
  if (previous.shown >= previous.source.length && previous.arrivals.length === 0) {
    return previous
  }

  const backlog = Math.max(0, previous.source.length - previous.shown)
  let effectiveDelay = options.revealDelayMs ?? DEFAULT_REVEAL_DELAY_MS
  if (!options.streaming) {
    effectiveDelay = Math.min(effectiveDelay, FAST_DRAIN_DELAY_MS)
  } else if (backlog > BACKLOG_ACCEL_THRESHOLD) {
    const pressure = Math.min(1, (backlog - BACKLOG_ACCEL_THRESHOLD) / 800)
    effectiveDelay = Math.round(effectiveDelay - (effectiveDelay - FAST_DRAIN_DELAY_MS) * pressure)
  }
  effectiveDelay = Math.max(16, effectiveDelay)

  let position = previous.arrivals[0]?.from ?? previous.shown
  let due = previous.shown
  for (const arrival of previous.arrivals) {
    const fraction = Math.min(1, Math.max(0, (now - arrival.at) / effectiveDelay))
    position += (arrival.to - arrival.from) * fraction
    if (fraction >= 1) {
      due = Math.max(due, arrival.to)
    }
  }

  const holdPartialWord = options.streaming && due < previous.source.length
  const target = Math.max(due, snapPacedEnd(previous.source, position, holdPartialWord))
  const shown = Math.min(previous.source.length, Math.max(previous.shown, target))
  const remainingArrivals = previous.arrivals.filter(arrival => arrival.at + effectiveDelay > now && arrival.to > shown)

  if (shown >= previous.source.length) {
    return { source: previous.source, shown: previous.source.length, arrivals: [] }
  }

  return {
    source: previous.source,
    shown,
    arrivals: remainingArrivals,
  }
}

/**
 * Find the safe starting offset of the tail slice that appeared within the fade window.
 */
export function computeFadeFromOffset(
  samples: readonly { at: number; length: number }[],
  shownLength: number,
  now: number,
  windowMs = WORD_FADE_WINDOW_MS,
): number {
  const cutoff = now - windowMs
  let base = 0
  for (const sample of samples) {
    if (sample.at <= cutoff) {
      base = sample.length
    } else {
      break
    }
  }
  const clamped = Math.max(base, shownLength - MAX_FADE_TAIL_CHARS)
  return Math.min(shownLength, Math.max(0, clamped))
}
