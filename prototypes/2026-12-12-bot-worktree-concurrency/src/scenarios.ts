import mint from './assets/mint.webp'
import honey from './assets/honey.webp'
import grape from './assets/grape.webp'

export const scenes = [
  ['normal', '选择与写回'], ['queue', '同仓排队'], ['dependency', '缺少依赖'],
  ['local', '用户改过同一文件'], ['merge', '同文件可试合'], ['conflict', '候选冲突'],
  ['fail', '组合测试失败'], ['missing', '必要检查缺失'], ['advance', '目标版本变化'],
  ['lost', '写回时断线'], ['remote', 'DSH 查看'],
] as const

export const people = [
  { name: '青禾', job: '修复列表翻页', pic: mint, tree: 'WT-104', time: '14:08' },
  { name: '小满', job: '补全详情空状态', pic: honey, tree: 'WT-105', time: '14:18' },
  { name: '紫苏', job: '优化搜索提示', pic: grape, tree: 'WT-106', time: '14:21' },
]
export type Change = {file: string, line: number, rows: string[]}
export const commonFile = 'src/contacts/display.ts'
export function sample(id: number, scene: string, version: number): Change[] {
  const shared = ['merge', 'conflict'].includes(scene)
  if (id === 0) {
    const file = shared ? commonFile : 'src/contacts/paging.ts'
    if (version === 2) return [
      { file, line: 25, rows: ['-  return Math.max(1, page)', '+  return Math.max(1, Math.trunc(page))'] },
      { file: 'tests/paging.test.ts', line: 13, rows: ['+  expect(pageFor(2.5)).toBe(2)'] },
    ]
    return [
      { file, line: 22, rows: [
        ' export function pageFor(value?: number) {', '-  return value ?? 1',
        '+  const page = Number(value)', '+  if (!Number.isFinite(page)) return 1',
        '+  return Math.max(1, page)', ' }',
      ] },
      { file: 'tests/paging.test.ts', line: 10, rows: [
        " test('翻页时修正无效页码', () => {", '+  expect(pageFor(0)).toBe(1)',
        '+  expect(pageFor(-1)).toBe(1)', '+  expect(pageFor(NaN)).toBe(1)', ' })',
      ] },
    ]
  }
  if (id === 1 && scene === 'dependency') return [
    { file: 'tests/list-navigation.test.ts', line: 19, rows: [
      "+test('列表拒绝无效翻页参数', () => {", '+  expect(pageFor(Infinity)).toBe(1)', '+})',
    ] },
  ]
  if (id === 1 && scene === 'conflict') return [
    { file: commonFile, line: 22, rows: [
      ' export function pageFor(value?: number) {', '-  return value ?? 1', '+  return value || 1', ' }',
    ] },
  ]
  if (id === 1) return [
    { file: shared ? commonFile : 'src/contacts/detail.ts', line: 48, rows: [
      ' export function companyLabel(name?: string) {', "-  return name ?? ''", "+  return name?.trim() || '暂未填写'", ' }',
    ] },
    { file: 'tests/detail.test.ts', line: 18, rows: [
      "+test('显示公司名称缺省提示', () => {", "+  expect(companyLabel(' ')).toBe('暂未填写')", '+})',
    ] },
  ]
  return [{ file: 'src/contacts/search.ts', line: 8, rows: ["-const hint = '搜索'", "+const hint = '按姓名或公司搜索'"] }]
}
