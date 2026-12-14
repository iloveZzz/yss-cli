// Four independent bytes, 256 visually distinct choices each. Keep both lists in protocol order.
const prefixes = ['红', '黄', '蓝', '绿', '白', '黑', '紫', '金', '银', '橙', '青', '灰', '粉', '棕', '彩', '玉']
const nouns = ['苹果', '飞机', '月亮', '海星', '雨伞', '森林', '鲸鱼', '火车', '钢琴', '风筝', '灯塔', '雪山', '铃铛', '蝴蝶', '城堡', '河流']

export function codeWords(proof: Uint8Array): string[] {
  if (proof.length < 4) throw new Error('Invalid code proof')
  return Array.from(proof.subarray(0, 4), (byte) => prefixes[byte >> 4]! + nouns[byte & 15]!)
}
