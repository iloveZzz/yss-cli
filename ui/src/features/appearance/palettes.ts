import type { Appearance } from '@yss/protocol/appearance'

export const grokColors = {
  green: { name: '绿色', light: '#05A35C', dark: '#52DF9C' },
  blue: { name: '蓝色', light: '#207FED', dark: '#78B9FF' },
  violet: { name: '紫色', light: '#8856D9', dark: '#C6A2FF' },
  orange: { name: '橙色', light: '#D26A10', dark: '#FFB36A' },
  graphite: { name: '石墨灰', light: '#404040', dark: '#D4D4D4' },
} satisfies Record<Appearance['grokColor'], { name: string; light: string; dark: string }>

export const themes = [
  {
    name: 'Grok',
    id: 'grok',
    light: ['#FFFFFF', '#1C1C1C', grokColors.green.light, '#FBFBFB'],
    dark: ['#222222', '#F5F5F5', grokColors.green.dark, '#171717'],
  },
  {
    name: 'YSS 经典',
    id: 'classic',
    light: ['#FFFFFF', '#1C273C', '#365FD5', '#E5EFFD'],
    dark: ['#182132', '#E8EEFA', '#91B4FF', '#101727'],
  },
  {
    name: '简净灰',
    id: 'graphite',
    light: ['#F6F7F8', '#20242A', '#445267', '#E8EBEE'],
    dark: ['#202226', '#ECEEF1', '#B6C5D9', '#15171B'],
  },
  {
    name: '海蓝',
    id: 'ocean',
    light: ['#F1F8FD', '#132C41', '#006198', '#D5EAF7'],
    dark: ['#102838', '#DCF3FF', '#6AC8FF', '#091D2B'],
  },
  {
    name: 'Vercel',
    id: 'vercel',
    light: ['#FFFFFF', '#171717', '#0070F3', '#FAFAFA'],
    dark: ['#000000', '#EDEDED', '#52A8FF', '#0A0A0A'],
  },
  {
    name: '暖砂',
    id: 'sand',
    light: ['#FCF6EA', '#402E20', '#904611', '#F1E5D1'],
    dark: ['#30251B', '#F8EAD6', '#F5B47A', '#211A14'],
  },
  {
    name: '暮紫',
    id: 'violet',
    light: ['#F8F5FE', '#332446', '#6940AA', '#EAE2F8'],
    dark: ['#281F39', '#F1E9FF', '#C8ACFF', '#1A1428'],
  },
] as const
export { zoomLevels as zooms } from '@yss/protocol/appearance'
export const entrances = { desktop: '桌面', browser: '浏览器', dsh: 'DSH' }
export const fonts = [
  {
    key: 'ui',
    name: '界面与 Bot 正文',
    desc: '菜单、表单和对话中的普通文字',
    sample: '今日进度 · YSS 工作台 2026',
    options: ['系统默认', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Songti SC'],
  },
  {
    key: 'code',
    name: '代码字体',
    desc: '行内代码、代码块和文件差异',
    sample: 'const 总数 = 42  // I l 1 · O 0',
    options: ['系统等宽', 'Menlo', 'Consolas', 'JetBrains Mono', 'Courier New'],
  },
  {
    key: 'term',
    name: '终端与命令输出',
    desc: '命令输出及可用的内置终端',
    sample: '09:24  ✓ 检查完成    12 / 12',
    options: ['系统等宽', 'Menlo', 'Consolas', 'JetBrains Mono', 'Courier New'],
  },
] as const
export type FontKey = 'ui' | 'code' | 'term'
export function family(f: FontKey, name: string) {
  const fallback =
    f === 'ui'
      ? '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif'
      : 'ui-monospace,SFMono-Regular,Menlo,Consolas,"PingFang SC","Microsoft YaHei",monospace'
  return (name ? JSON.stringify(name) + ',' : '') + fallback
}
