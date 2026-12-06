import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

export const scenarios = [
  { id: 'standard', label: '正常办理' },
  { id: 'service', label: '本机服务未连接' },
  { id: 'draft', label: '已有草稿与附件' },
  { id: 'checkout', label: '检出不一致' },
  { id: 'privacy', label: '发送范围待核实' },
  { id: 'unknown', label: '提交结果未知' },
  { id: 'migration', label: '旧工作台恢复' },
] as const

type Scenario = typeof scenarios[number]['id']
export type Screen = 'workbench' | 'projects' | 'specs' | 'spec' | 'session' | 'recovery'
type Phase = 'none' | 'draft' | 'pending' | 'complete'
type Mode = 'read' | 'edit'

export interface DemoState {
  screen: Screen
  phase: Phase
  mode: Mode
  text: string
  attached: boolean
  reviewAttachmentSelected: boolean
  originalDraftText: string
  legacyDraft: boolean
  connected: boolean
  checked: boolean
  recoveryDetail: boolean
}

export const sample = {
  name: '交付清单导出',
  spec: 'S-014',
  version: 'r3',
  home: 'Atlas 产品',
  project: 'atlas-web',
  folder: '~/Projects/atlas-web',
  branch: 'release/export',
  target: 'docs/export-checklist.md',
  session: 'DSH-0248',
  receipt: 'R-0248',
}

const startingPrompt = '核对交付清单的导出说明，检查文档是否说明仅导出当前已勾选的记录。'
export const originalDraft = {
  spec: 'S-013',
  title: '发布评审',
  text: '发布前请核对评审结论，保留附件中的待答事项。',
  attachment: '评审意见.md',
}

function seed(id: Scenario | undefined): DemoState {
  let screen: Screen = 'spec'
  if (id === 'standard' || id === 'service') screen = 'workbench'
  if (id === 'migration') screen = 'recovery'
  return {
    screen,
    phase: 'none',
    mode: 'read',
    text: startingPrompt,
    originalDraftText: originalDraft.text,
    legacyDraft: false,
    reviewAttachmentSelected: false,
    attached: id !== 'draft',
    connected: id !== 'service',
    checked: id !== 'checkout',
    recoveryDetail: false,
  }
}

function currentScenario() {
  const hash = location.hash.slice(1) || 'standard'
  return scenarios.find(item => item.id === hash)?.id
}

function storageKey(id: Scenario) {
  return id === 'draft' ? 'yss-dsh-prototype-v3/draft' : 'yss-dsh-prototype-v2/' + id
}

function restore(id: Scenario | undefined): DemoState {
  const initial = seed(id)
  if (!id) return initial
  try {
    const raw = sessionStorage.getItem(storageKey(id))
    if (!raw && id === 'draft') {
      const legacy = JSON.parse(sessionStorage.getItem('yss-dsh-prototype-v2/draft') || 'null')
      if (legacy?.phase === 'draft' && typeof legacy.text === 'string') {
        initial.originalDraftText = legacy.text
        initial.legacyDraft = true
      }
    }
    if (!raw) return initial
    const saved = JSON.parse(raw)
    if (saved && ['workbench', 'projects', 'specs', 'spec', 'session', 'recovery'].includes(saved.screen)
      && ['none', 'draft', 'pending', 'complete'].includes(saved.phase)
      && ['read', 'edit'].includes(saved.mode) && typeof saved.text === 'string'
      && ['attached', 'connected', 'checked', 'recoveryDetail'].every(key => typeof saved[key] === 'boolean')) {
      return {
        ...initial,
        ...saved,
        originalDraftText: typeof saved.originalDraftText === 'string' ? saved.originalDraftText : initial.originalDraftText,
        reviewAttachmentSelected: id === 'draft' && saved.reviewAttachmentSelected === true,
        legacyDraft: id === 'draft' && saved.legacyDraft === true,
      }
    }
  } catch { /* A restricted preview can keep the exercise in memory. */ }
  return initial
}

export function useDemo() {
  const scenario = ref(currentScenario())
  const state = ref(restore(scenario.value))
  const currentBranch = computed(() => state.value.checked ? sample.branch : 'main')
  const selectedMaterials = computed(() => {
    const materials = []
    if (state.value.attached) materials.push(sample.name + ' · ' + sample.version)
    if (scenario.value === 'draft' && state.value.reviewAttachmentSelected) materials.push(originalDraft.attachment)
    return materials
  })
  const blockedReason = computed(() => {
    if (!state.value.checked) return '当前检出与 Spec 绑定不一致。请先核对原工程。'
    if (scenario.value === 'privacy') return '此宿主尚未核实原稿能否从模型请求及附带日志中排除。已保留原稿，请返回 Spec 在本地查阅。'
    if (!state.value.attached) return '已有草稿与附件已保留。请确认是否附加这份 Spec。'
    if (!state.value.text.trim()) return '填写本轮指令后可以发送。'
    return ''
  })

  watch([state, scenario], () => {
    if (!scenario.value) return
    try { sessionStorage.setItem(storageKey(scenario.value), JSON.stringify(state.value)) }
    catch { /* The current page remains usable when session storage is unavailable. */ }
  }, { deep: true, flush: 'post' })

  function loadHash() {
    scenario.value = currentScenario()
    state.value = restore(scenario.value)
  }
  onMounted(() => window.addEventListener('hashchange', loadHash))
  onUnmounted(() => window.removeEventListener('hashchange', loadHash))

  function choose(id: Scenario) {
    if (scenario.value === id) return
    location.hash = id
  }
  function reset() { state.value = seed(scenario.value) }
  function openSession() {
    if (!state.value.connected) return
    if (state.value.phase === 'none') state.value.phase = 'draft'
    state.value.screen = 'session'
  }
  function send() {
    if (state.value.phase !== 'draft' || blockedReason.value) return
    state.value.phase = scenario.value === 'unknown' ? 'pending' : 'complete'
  }
  function reconcile() {
    if (state.value.phase === 'pending') state.value.phase = 'complete'
  }
  return { state, scenario, currentBranch, selectedMaterials, blockedReason, choose, reset, openSession, send, reconcile }
}
