export const botAvatarShapes = ['side-part', 'crop', 'updo', 'shoulder-length', 'glasses', 'stand-collar'] as const
export const botAvatarColors = ['indigo', 'teal', 'marine', 'plum', 'rust', 'gold', 'moss', 'slate'] as const

export interface BotAvatarChoice {
  shape: typeof botAvatarShapes[number]
  color: typeof botAvatarColors[number]
}

const combinations: BotAvatarChoice[] = botAvatarColors.flatMap(color => botAvatarShapes.map(shape => ({ shape, color })))

function avatarKey(avatar: BotAvatarChoice) {
  return avatar.shape + ':' + avatar.color
}

export function isBotAvatar(value: unknown): value is BotAvatarChoice {
  if (!value || typeof value !== 'object' || !('shape' in value) || !('color' in value)) return false
  return combinations.some(option => option.shape === value.shape && option.color === value.color)
}

export function chooseBotAvatar(occupied: readonly BotAvatarChoice[], seed: string, exclude?: BotAvatarChoice): BotAvatarChoice {
  const avoid = new Set(occupied.map(avatarKey))
  const candidates = exclude ? combinations.filter(option => avatarKey(option) !== avatarKey(exclude)) : combinations
  const unused = candidates.filter(option => !avoid.has(avatarKey(option)))
  const pool = unused.length ? unused : candidates
  let hash = 0
  for (const character of seed) hash = (Math.imul(31, hash) + character.charCodeAt(0)) >>> 0
  return { ...pool[hash % pool.length] }
}
