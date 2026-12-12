import type { BotAvatarChoice as Portrait } from '@/services/workbench-bots'
import diamond from '@/assets/bot/orange.webp'
import square from '@/assets/bot/mint.webp'
import cloud from '@/assets/bot/grape.webp'
import dome from '@/assets/bot/lagoon.webp'
import capsule from '@/assets/bot/lilac.webp'
import triangle from '@/assets/bot/honey.webp'

// Wire names match BotAvatarChoice. Colour and silhouette are independent.
const outlines = {
  'side-part': [diamond, 32],
  crop: [square, 157],
  updo: [cloud, 278],
  'shoulder-length': [dome, 175],
  glasses: [capsule, 277],
  'stand-collar': [triangle, 42],
} as const
const tones = {
  indigo: 235,
  teal: 157,
  marine: 182,
  plum: 278,
  rust: 24,
  gold: 44,
  moss: 92,
  slate: 208,
}
export function renderPortrait(p: Portrait) {
  const [src, hue] = outlines[p.shape]
  const saturation = p.color === 'slate' ? 0.22 : p.color === 'moss' ? 0.72 : 1
  return { src, filter: 'hue-rotate(' + (tones[p.color] - hue) + 'deg) saturate(' + saturation + ')' }
}
