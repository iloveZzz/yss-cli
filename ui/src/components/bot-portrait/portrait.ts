import { chooseBotAvatar, isBotAvatar, type BotAvatarChoice as Portrait } from '@yss/protocol/bot-avatar'
import diamond from '@/assets/bot/orange.webp'
import square from '@/assets/bot/mint.webp'
import cloud from '@/assets/bot/grape.webp'
import dome from '@/assets/bot/lagoon.webp'
import capsule from '@/assets/bot/lilac.webp'
import triangle from '@/assets/bot/honey.webp'

// Current assistants keep the same portrait in the live list and channel thumbnails.
export function resolveBotPortrait(avatar: Portrait | undefined, identity: string): Portrait {
  return isBotAvatar(avatar) ? avatar : chooseBotAvatar([], identity)
}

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

// Same identity palette and silhouettes as the textured portraits. The eye
// centres mirror the resting WebP faces, separate from live expressions.
export const flatColors = {
  indigo: '#617dd5',
  teal: '#20bf79',
  marine: '#14b9be',
  plum: '#9257cd',
  rust: '#f37d42',
  gold: '#f4aa21',
  moss: '#86ae45',
  slate: '#728294',
} satisfies Record<Portrait['color'], string>

export const silhouettes = {
  'side-part': {
    path: 'M37 11 Q50 -2 63 11 L90 38 Q102 50 90 62 L63 89 Q50 102 37 89 L10 62 Q-2 50 10 38Z',
    eyes: 'M36 42l7 4 M61 46l7 -4',
  },
  crop: {
    path: 'M50 5 C86 5 94 12 94 47 L94 54 C94 88 86 95 51 95 C13 95 6 90 6 54 L6 47 C6 12 14 5 50 5Z',
    eyes: 'M18 49h6 M42 49h6',
  },
  updo: {
    path: 'M27 90 C10 90 4 81 4 69 Q4 52 21 45 C18 9 64 -3 77 34 Q79 39 79 45 C102 52 102 91 76 90 Q53 87 27 90Z',
    eyes: 'M42 57v4 M64 57v4',
  },
  'shoulder-length': {
    path: 'M9 69 Q12 8 50 8 Q88 8 92 69 Q95 92 75 92 H24 Q5 92 9 69Z',
    eyes: 'M50 44l3 9 M71 42l3 9',
  },
  glasses: {
    path: 'M34 17 H66 C108 17 108 83 66 83 H34 C-8 83 -8 17 34 17Z',
    eyes: 'M28 46v7 M50 46v7',
  },
  'stand-collar': {
    path: 'M35 17 Q50 -6 65 17 L94 70 Q104 93 79 93 H21 Q-3 93 6 70Z',
    eyes: 'M40 62v5 M62 62v5',
  },
} satisfies Record<Portrait['shape'], { path: string; eyes: string }>
