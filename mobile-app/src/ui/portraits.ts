import diamond from './art/felt/orange.webp'
import square from './art/felt/mint.webp'
import cloud from './art/felt/grape.webp'
import dome from './art/felt/lagoon.webp'
import capsule from './art/felt/lilac.webp'
import triangle from './art/felt/honey.webp'

// Wire names match BotAvatarChoice. Colour and silhouette are independent.
export const outlines = {
  'side-part': [diamond, 32],
  crop: [square, 157],
  updo: [cloud, 278],
  'shoulder-length': [dome, 175],
  glasses: [capsule, 277],
  'stand-collar': [triangle, 42],
} as const
export const tones = {
  indigo: 235,
  teal: 157,
  marine: 182,
  plum: 278,
  rust: 24,
  gold: 44,
  moss: 92,
  slate: 208,
}
export type Portrait = { shape: keyof typeof outlines; color: keyof typeof tones }
export type Reaction = 'reply' | 'waiting' | 'complete'
export function portrait(value: unknown): Portrait | undefined {
  const a = value as Portrait | undefined
  if (
    a &&
    Object.prototype.hasOwnProperty.call(outlines, a.shape) &&
    Object.prototype.hasOwnProperty.call(tones, a.color)
  )
    return { shape: a.shape, color: a.color }
}
export function renderPortrait(p: Portrait) {
  const [src, hue] = outlines[p.shape]
  const saturation = p.color === 'slate' ? 0.22 : p.color === 'moss' ? 0.72 : 1
  return { src, filter: 'hue-rotate(' + (tones[p.color] - hue) + 'deg) saturate(' + saturation + ')' }
}
