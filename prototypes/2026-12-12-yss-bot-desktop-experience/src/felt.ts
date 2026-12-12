import type { InjectionKey } from 'vue'
import type { BotAvatarChoice } from '@/services/workbench-bots'
import orange from './art/felt/orange.webp'
import mint from './art/felt/mint.webp'
import lagoon from './art/felt/lagoon.webp'
import grape from './art/felt/grape.webp'
import raspberry from './art/felt/raspberry.webp'
import lilac from './art/felt/lilac.webp'
import coral from './art/felt/coral.webp'
import blue from './art/felt/blue.webp'
import honey from './art/felt/honey.webp'

// 预览映射。使用固定坐标，不按姓名、当前列表顺序或设备在线状态分配。
const art = { orange, mint, lagoon, grape, raspberry, lilac, coral, blue, honey }
const faces = ['orange', 'mint', 'lagoon', 'grape', 'raspberry', 'lilac', 'coral', 'blue', 'honey'] as const
const shapeOffset: Record<BotAvatarChoice['shape'], number> = {
  'side-part': 3,
  crop: 1,
  updo: 7,
  'shoulder-length': 5,
  glasses: 0,
  'stand-collar': 6,
}
const colorOffset: Record<BotAvatarChoice['color'], number> = {
  indigo: 0,
  teal: 1,
  marine: 2,
  plum: 3,
  rust: 4,
  gold: 5,
  moss: 6,
  slate: 7,
}
export function feltFor(choice?: BotAvatarChoice) {
  if (!choice) return
  const key = faces[(shapeOffset[choice.shape] + colorOffset[choice.color]) % faces.length]
  return key ? { key, url: art[key] } : undefined
}

export const peerFaces: InjectionKey<(key: string) => string[]> = Symbol('peerFaces')
