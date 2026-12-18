import { computed, ref, watch, nextTick } from 'vue'
import { projectKey, coordinate, validPackage, validVersion, pathError, normalized } from './validation'
export const cases = ['标准新建', 'SCRM 存量补齐', '旧版 CLI', '后端技能中断']
export const ddd = '七模块 DDD'
export const six = '六模块 DDD'
export const mvc = '分层 MVC'
export const reuse = '复用已有'
export const skip = '暂不接入'
export const vue = 'Vue 3'
export const modes = [
  ['新建 Home', reuse],
  [ddd, six, mvc, reuse, skip],
  [vue, reuse, skip],
]
export const labels = ['Spec', 'Java 后端', 'Vue 前端']
export const roles = ['spec', 'backend', 'frontend']
export const example = ref(cases[0])
export const legacy = computed(() => example.value === cases[1])
export const step = ref(0)
export const stage = ref(-1)
export const paused = ref(false)
export const viewing = ref('工程摘要可见')
export const validation = ref(false)
export const domain = ref('')
export const team = ref('')
export const scope = ref('')
export const commits = ref<boolean[]>([])
export const newRepos = computed(() => active.value.filter((i) => choices.value[i] !== reuse))
export const toCommit = computed(() => newRepos.value.filter((i) => commits.value[i]))
export const product = ref('客户协作平台')
export const code = ref('care')
export const parent = ref('/Projects')
export const group = ref('com.example')
export const base = ref('com.example.care')
export const version = ref('1.0.0-SNAPSHOT')
export const choices = ref(modes.map((row) => row[0]))
export const skills = ref([true, true, true])
// Keep both drafts. Choosing a different mode must never retarget a selected checkout.
export const custom = ref<(string | undefined)[]>([])
const existing = ref<string[]>([])
export const mapKeys = ref([...roles])
export const mapping = computed(() => (choices.value[0] === reuse ? mapKeys.value.map((k) => k.trim()) : roles))
export const followsParent = computed(() =>
  active.value.some((i) => choices.value[i] !== reuse && custom.value[i] === undefined),
)
export const paths = computed(() =>
  roles.map((role, i) => {
    if (choices.value[i] === reuse) return existing.value[i] ?? ''
    if (custom.value[i] !== undefined) return custom.value[i]
    if (!parent.value.trim() || !code.value.trim()) return ''
    return normalized(parent.value) + '/' + code.value.trim() + '-' + role
  }),
)
export function updatePath(i: number, value: string | number) {
  if (choices.value[i] === reuse) existing.value[i] = String(value)
  else custom.value[i] = String(value)
}
export const names = computed(() =>
  paths.value.map((path) => normalized(path).split('/').pop() || '待填写目录'),
)
export const active = computed(() => [0, 1, 2].filter((i) => choices.value[i] !== skip))
export function repoName(i: number) {
  const name = names.value[i]
  return active.value.some((j) => j !== i && names.value[j] === name)
    ? name + '（' + mapping.value[i] + '）'
    : name
}
export const isNewJava = computed(() => [ddd, six, mvc].includes(choices.value[1]))
const standardModules = ['Client', 'Domain', 'Application', 'Infrastructure', 'Adapter', 'Bootstrap']
const recipes: Record<string, { modules: string[]; note: string }> = {
  [ddd]: {
    modules: [...standardModules, 'ACL'],
    note: 'Web 位于 Adapter 下。ACL 只保留空骨架，不含业务权限。',
  },
  [six]: { modules: standardModules, note: 'Web 位于 Adapter 下，不生成 ACL。' },
  [mvc]: { modules: ['Server', 'Service', 'Repository'], note: '保留独立启动入口，不生成 DDD 模块。' },
}
export const backendRecipe = computed(() => recipes[choices.value[1]])
export const details = computed(() =>
  backendRecipe.value ? backendRecipe.value.modules.join('、') + '。' + backendRecipe.value.note : '',
)
export const problems = computed(() => {
  const errors: Record<string, string> = {}
  if (!/^[\p{L}\p{N} _.-]+$/u.test(product.value.trim()) || ['.', '..'].includes(product.value.trim()))
    errors.product = '请填写产品名称，可用文字、数字、空格、点、下划线和连字符。'
  if (!projectKey.test(code.value.trim()))
    errors.code = '项目标识以小写字母开头，可用小写字母、数字和单连字符。'
  if (followsParent.value && (!parent.value.trim() || (parent.value.trim() !== '/' && pathError(parent.value))))
    errors.parent = '请填写存放目录的绝对路径。'
  const validPaths: number[] = []
  for (const i of active.value) {
    const id = 'path' + i
    const isExisting = choices.value[i] === reuse
    if (choices.value[0] === reuse) {
      const key = mapping.value[i]
      if (!/^[\p{L}\p{N}_.-]{1,100}$/u.test(key)) errors['map' + i] = '请填写有效的地图标识。'
      else if (active.value.some((j) => i !== j && mapping.value[j] === key))
        errors['map' + i] = '地图标识重复，请核对已有地图。'
    }
    if (!isExisting && custom.value[i] === undefined && (errors.parent || errors.code)) continue
    const current = normalized(paths.value[i])
    const error = pathError(paths.value[i])
    if (error) {
      errors[id] = error
      continue
    }
    if (i !== 0 && !isExisting && (!projectKey.test(names.value[i]) || names.value[i].length > 128))
      errors[id] = '新建应用的目录名须以小写字母开头，仅用小写字母、数字和单连字符，最多 128 个字符。'
    for (const j of validPaths) {
      const other = normalized(paths.value[j])
      if (current === other || current.startsWith(other + '/') || other.startsWith(current + '/')) {
        errors[id] = '工程目录重叠，请与' + labels[j] + '分开。'
        errors['path' + j] = '工程目录重叠，请与' + labels[i] + '分开。'
      }
    }
    validPaths.push(i)
  }
  if (isNewJava.value) {
    if (example.value === cases[2] && choices.value[1] === ddd)
      errors.recipe = 'CLI 4.4.0 不支持七模块 DDD。升级后重新核对，或主动改选六模块 DDD、分层 MVC。'
    if (group.value.trim().length > 150 || !coordinate.test(group.value.trim()))
      errors.group = 'Group ID 可用英文、数字、点、下划线或连字符，工作台最多 150 个字符。'
    if (base.value.trim().length > 150 || !validPackage(base.value.trim()))
      errors.base = '每段以小写字母开头，仅用小写字母和数字，避开保留字，工作台最多 150 个字符。'
    if (!validVersion(version.value.trim())) errors.version = '请填写精确版本，如 1.0.0-SNAPSHOT。'
  }
  return errors
})
// An overlap flags both paths. Follow the form's reading order, regardless of detection order.
const fieldOrder = [
  'product',
  'code',
  'parent',
  'map0',
  'map1',
  'map2',
  'path0',
  'recipe',
  'path1',
  'group',
  'base',
  'version',
  'path2',
]
export const issue = computed(() => fieldOrder.find((id) => problems.value[id]))
export const advanced = ref(false)
export const extras = ref(false)
export function locateIssue() {
  if (issue.value === 'version') advanced.value = true
  // The collapsible inserts its input after its own render tick.
  requestAnimationFrame(() => {
    const id = issue.value
    if (!id || step.value !== 0) return
    const field = document.getElementById(id)
    field?.focus({ preventScroll: true })
    field?.scrollIntoView({ block: 'center' })
  })
}
export const items = computed(() => [
  ...active.value.map((i) => ({
    title: names.value[i],
    action: choices.value[i] === reuse ? '复用' : '新建',
    note:
      choices.value[i] === reuse
        ? !legacy.value
          ? '沿用现有检出与手工资料，仅登记和绑定'
          : [
              '已有范围主规格、Wiki 和人工地图均保留',
              '初始 MVC，现为七模块 DDD。保留源码与收据',
              '保留已有 Vue 应用、锁文件及手工说明',
            ][i]
        : i === 0
          ? 'Spec 资料与技能、项目身份、README、词汇及规格与原型目录。范围说明不计为正式规格。'
          : choices.value[i] +
            (skills.value[i] ? ' · 含工程技能' : ' · 不安装技能') +
            (i === 1 ? ' · ' + details.value : ''),
    role: i,
  })),
  {
    title: 'Home 与知识库',
    action: legacy.value ? '保留' : choices.value[0] === reuse ? '核对' : '新建',
    role: 3,
    note: legacy.value
      ? '保留 mobile 和既有标识、人工地图列与 Wiki 范围主规格。'
      : (choices.value[0] === reuse
          ? '核对原地图，保留既有 Wiki 与未选成员。'
          : '创建 REPOSITORIES.md、wiki/index.md、wiki/scope.md 和 docs/adr/。') +
        (newRepos.value.some((i) => i !== 0) ? '新建应用的 README 指向上游 Home、地图和范围。' : ''),
  },
  {
    title: '登记与本机绑定',
    action: legacy.value ? '补齐' : '核验',
    role: 4,
    note:
      (legacy.value ? '复用工作台登记，仅补缺少的个人绑定。' : '核实工程身份和岗位。') +
      '仅在忽略且未跟踪时写入 .yss/home-local.json。' +
      (choices.value[0] === reuse ? '沿用已有忽略规则。' : '在新 Home 的 .gitignore 中排除本机绑定。'),
  },
  ...(toCommit.value.length
    ? [
        {
          title: '本地提交',
          action: '提交',
          role: 6,
          note:
            toCommit.value.map((i) => repoName(i)).join('、') + ' · 只提交本次生成的共享文件，不含个人绑定。',
        },
      ]
    : []),
  ...(validation.value
    ? [
        {
          title: '构建所选应用',
          action: '验证',
          role: 5,
          note: '仅对新建应用使用演示环境的本地依赖缓存，不启动服务。',
        },
      ]
    : []),
])
export const canInterrupt = computed(() => example.value === cases[3] && isNewJava.value && skills.value[1])
export const waitReceipt = ref(false)
export const unknown = ref(false)
export function verifyReceipt() {
  if (step.value === 2 && paused.value && unknown.value) {
    unknown.value = false
    go(2)
  }
}
export const resumed = ref(false)
export const deferred = ref(false)
export const checkedAt = ref('')
let timer: ReturnType<typeof setTimeout>
// On short screens the preview and confirmation buttons occupy the same coordinates.
export const previewSettling = ref(false)
let previewTimer: ReturnType<typeof setTimeout>
export function preview() {
  if (issue.value || step.value !== 0) return
  previewSettling.value = true
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => {
    previewSettling.value = false
  }, 450)
  go(1)
}
export function go(page: number) {
  step.value = page
  nextTick(() => {
    document.querySelector('.split')?.scrollTo(0, 0)
    document.querySelector<HTMLElement>('#title')?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  })
}
export function start(resume = false) {
  if (
    issue.value ||
    previewSettling.value ||
    unknown.value ||
    (resume ? step.value !== 2 || !paused.value : step.value !== 1)
  )
    return
  resumed.value = resume
  if (!resume) stage.value = 0
  paused.value = false
  go(2)
  function advance() {
    if (!resume && canInterrupt.value && items.value[stage.value].role === 1) {
      paused.value = true
      unknown.value = waitReceipt.value
      go(2)
      return
    }
    if (++stage.value >= items.value.length) {
      checkedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      go(3)
    } else timer = setTimeout(advance, 560)
  }
  timer = setTimeout(advance, 560)
}
export function reset() {
  clearTimeout(timer)
  clearTimeout(previewTimer)
  previewSettling.value = false
  product.value = legacy.value ? '医疗 SCRM' : '客户协作平台'
  code.value = legacy.value ? 'scrm' : 'care'
  parent.value = legacy.value ? '/Projects/SCRM' : '/Projects'
  base.value = 'com.example.care'
  group.value = 'com.example'
  version.value = '1.0.0-SNAPSHOT'
  existing.value = legacy.value
    ? ['pd-spec', 'scrm-backend', 'scrm-frontend'].map((n) => '/Projects/SCRM/' + n)
    : []
  mapKeys.value = legacy.value ? ['home', 'api', 'web'] : [...roles]
  choices.value = modes.map((row) => (legacy.value ? reuse : row[0]))
  waitReceipt.value = unknown.value = advanced.value = extras.value = deferred.value = resumed.value = false
  checkedAt.value = ''
  skills.value = [true, true, true]
  custom.value = []
  domain.value = team.value = scope.value = ''
  commits.value = []
  stage.value = -1
  paused.value = validation.value = false
  viewing.value = '工程摘要可见'
  go(0)
}
watch(example, reset)
watch(
  () => choices.value.slice(),
  (modes) => {
    modes.forEach((mode, i) => {
      if (mode === reuse && existing.value[i] === undefined)
        existing.value[i] = '/Existing/' + code.value.trim() + '-' + roles[i]
    })
  },
)

// A return to the unchanged preview is harmless. A different target cannot inherit consent.
const proposal = computed(() =>
  JSON.stringify([
    product.value.trim(),
    code.value.trim(),
    choices.value[0] === reuse ? null : [domain.value, team.value, scope.value],
    active.value.map((i) => [
      i,
      choices.value[i],
      mapping.value[i],
      normalized(paths.value[i]),
      choices.value[i] === reuse ? null : skills.value[i],
    ]),
    isNewJava.value ? [group.value.trim(), base.value.trim(), version.value.trim()] : null,
  ]),
)
watch(proposal, () => {
  commits.value = []
  validation.value = waitReceipt.value = false
})
