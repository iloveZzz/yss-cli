import { computed, ref, watch } from 'vue'
import { readChannelProjects, type ChannelProject, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { draftClause, mentionedClauseIds } from '@yss/protocol/spec-reader'
import { removed } from '../schemas/board'

const presets: Record<string, [string, string]> = {
  只读复验: ['复验', '逐条记录前提、预期、实际结果及可回查的证据。'],
  核对材料: ['核对交付材料', '列出材料依据、差异与待补内容。'],
  自定义: ['', ''],
  对比差异: ['对比版本差异', '按版本说明差异、影响与未覆盖范围。'],
}
type Draft = {
  signoffs: import('@/services/acceptance-board').Signoff[]
  title: string
  product: string
  included: string[]
  fields: {
    owner: string
    channel: string
    projects: string[]
    primary: string
    responsibility: string
    needsAcceptance: boolean
  }
  useDefault: boolean
  chosenBot?: string
  completion?: string
  choseProjects: boolean
  key: string
}
export type IntakeSession = {
  purpose: string
  drafts: Map<string, Draft>
  transfers: Map<string, { origin: string; draft: Draft }>
}
export type IntakeView = {
  brief: boolean
  direct?: boolean
  review: boolean
  expanded: boolean
  showAll: boolean
  advanced: boolean
  editBrief: boolean
  editNotes: boolean
  editProjects: boolean
}
export type IntakeProps = {
  board: BoardSnapshot
  reader?: Reader
  outside?: string[]
  selected: string[]
  parent?: Work
  showScope?: boolean
  inline?: boolean
  automatic?: boolean
  origin?: string
  resume?: IntakeView
  mode: string
  team: string
  busy: boolean
  drafts: Map<string, IntakeSession>
}

export function useIntake(props: IntakeProps) {
  const personal = props.mode === '建个人计划' || !!props.parent?.personal
  const brief = ref(props.resume?.brief ?? (props.mode === '准备 Bot 草稿'))
  const source = props.reader
  const initial = [...(props.parent?.scope?.clauses ?? props.selected)]
  const sessionKey = JSON.stringify([
    props.board.identity,
    props.board.actor,
    props.team,
    source?.specId,
    source?.version,
    [...initial].sort(),
    props.parent?.id, props.parent?.scope?.primary, props.parent?.projects, props.origin,
    props.mode,
  ])
  if (!props.drafts.has(sessionKey))
    props.drafts.set(sessionKey, { purpose: brief.value ? '核对材料' : '只读复验', drafts: new Map(), transfers: new Map() })
  const session = props.drafts.get(sessionKey)!
  const purposes = ['核对材料','只读复验','对比差异','自定义']
  if (!brief.value && props.mode === '准备 Bot 草稿' && !session.transfers.has(session.purpose)) brief.value = true
  const transferred = computed(() => !brief.value && props.mode === '准备 Bot 草稿')
  const purpose = computed({
    get: () => session.purpose,
    set: (v: string) => {
      session.purpose = v
    },
  })
  const available = computed(() => props.board.projects.filter((p) => !props.parent || props.parent.projects.includes(p.id)))
  const mapping = ref<ChannelProject[]>()
  const checking = ref(false)
  const projectError = ref('')
  const reload = ref(0)
  const projects = computed(() => available.value.filter((p) => !mapping.value || mapping.value.some((m) => m.repo === p.id)))
  const channels = computed(() => props.board.channels.filter((c) => !props.team || (c.sync && c.team === props.team)))
  function suggestion(included: string[]) {
    const first = source?.acs.find((c) => included.includes(c.id))
    if (!first || purpose.value === '自定义') return ''
    if (personal && props.parent) return '分项跟进 · ' + props.parent.title.slice(0,100)
    const name =
      first.title
        .replace(draftClause, '')
        .trim()
        .slice(0, 80) || '所选条款'
    return (
      (personal ? '跟进' : presets[purpose.value][0]) +
      '：' +
      name +
      (included.length > 1 ? '等 ' + included.length + ' 条' : '')
    )
  }
  function createDraft(): Draft {
    const home = available.value.find((p) => p.id === source?.projectId)
    return {
      signoffs: [],
      key: crypto.randomUUID(),
      included: [...initial],
      title: props.inline ? '' : suggestion(initial),
      product: !initial.length ? '' : personal ? '逐条核对验收条件，记录进展和待解决的问题。' : presets[purpose.value][1],
      fields: {
        owner: props.board.actor,
        channel: personal ? '' : (props.parent?.channel ?? (channels.value.length === 1 ? channels.value[0].id : '')),
        projects: props.parent
          ? [...props.parent.projects]
          : home
            ? [home.id]
            : available.value.length === 1
              ? [available.value[0].id]
              : [],
        primary: props.parent?.scope?.primary ?? '',
        responsibility: props.parent ? '子任务' : '交付',
        needsAcceptance: false,
      },
      useDefault: true,
      choseProjects: false,
    }
  }
  watch(
    purpose,
    (value) => {
      if (!session.drafts.has(value)) session.drafts.set(value, createDraft())
    },
    { immediate: true, flush: 'sync' },
  )
  const draft = computed(() =>
    transferred.value ? session.transfers.get(purpose.value)!.draft : session.drafts.get(purpose.value)!,
  )
  const fields = computed(() => draft.value.fields)
  const channel = computed(() => (!personal && !brief.value && props.team ? fields.value.channel : ''))
  const sharing = computed(() => {
    const current = channels.value.find(c => c.id === channel.value)
    return current && JSON.stringify([current.team, current.sync, current.projects])
  })
  watch(
    [channel, reload, sharing],
    async ([id], _, onCleanup) => {
      mapping.value = undefined
      projectError.value = ''
      checking.value = !!id && !!sharing.value
      if (!checking.value) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      try {
        const result = await readChannelProjects(props.team, id, controller.signal)
        if (controller.signal.aborted) return
        if (result.identity !== props.board.identity) {
          projectError.value = '账号已变化，请刷新看板'
          return
        }
        // Older services return a full board without the optional mapping. Creation still rechecks permissions.
        mapping.value = result.mapping
        if (result.mapping) {
          const allowed = projects.value
          const kept = fields.value.projects.filter((id) => allowed.some((p) => p.id === id))
          fields.value.projects = !draft.value.choseProjects && !kept.length && allowed.length === 1 ? [allowed[0].id] : kept
        }
      } catch {
        if (!controller.signal.aborted) projectError.value = '无法核对频道工程，请重试'
      } finally {
        if (!controller.signal.aborted) checking.value = false
      }
    },
    { immediate: true },
  )
  watch([draft, () => fields.value.channel], ([current, id], [before, previous]) => {
    if (current === before && id !== previous && previous && !brief.value) {
      fields.value.owner = props.board.actor
      draft.value.useDefault = false
      draft.value.chosenBot = ''
    }
  })
  function toggleProject(id: string, selected: boolean) {
    draft.value.choseProjects = true
    fields.value.projects = selected ? [...fields.value.projects, id] : fields.value.projects.filter((i) => i !== id)
  }
  function transfer() {
    const { title, product, included } = draft.value
    const origin = JSON.stringify([title, product, included, primary.value])
    if (session.transfers.get(purpose.value)?.origin !== origin) {
      const copy = createDraft()
      copy.fields.primary = fields.value.primary
      session.transfers.set(purpose.value, { origin, draft: { ...copy, title, product, included: [...included] } })
    }
    brief.value = false
  }

  const text = computed(() => draft.value.title + ' ' + draft.value.product)
  const mentions = computed(() => mentionedClauseIds(text.value))
  const explicit = computed(() => mentions.value.filter((i) => i.startsWith('FR-')))
  const mentionedAC = computed(() => mentions.value.filter((i) => !i.startsWith('FR-')))
  const ids = computed(() => (initial.length ? draft.value.included : mentionedAC.value))
  const rows = computed(() => source?.acs.filter((c) => (initial.length ? initial : ids.value).includes(c.id)) ?? [])
  const acs = computed(() => rows.value.filter((c) => ids.value.includes(c.id)))
  const refs = computed(() => [...new Set(acs.value.flatMap((c) => c.frRefs ?? []))])
  const common = computed(() => refs.value.filter((i) => acs.value.every((c) => c.frRefs?.includes(i))))
  const options = computed(
    () =>
      source?.frs
        .filter((f) => !ids.value.length || (common.value.length ? common.value : refs.value).includes(f.id))
        .map((f) => ({
          value: f.id,
          label: f.id + ' ' + f.title,
          description: acs.value.filter((c) => c.frRefs?.includes(f.id)).length + ' / ' + ids.value.length + ' 条关联',
        })) ?? [],
  )
  const inherited = personal ? props.parent?.scope?.primary : undefined
  const primary = computed(() =>
    inherited || (common.value.length === 1
      ? common.value[0]
      : fields.value.primary || (!initial.length && explicit.value.length === 1 ? explicit.value[0] : '')),
  )
  function include(next: string[]) {
    if (draft.value.title === suggestion(ids.value)) draft.value.title = suggestion(next)
    draft.value.included = next
    if (!options.value.some((f) => f.value === fields.value.primary)) fields.value.primary = ''
  }
  const bound = computed(() => !!(ids.value.length || primary.value))
  const canAccept = computed(() => !!props.team && !personal && !brief.value && (!!ids.value.length || fields.value.needsAcceptance))
  const primaryLabel = computed(() => inherited ? inherited + ' · 随上级计划' : options.value.find((f) => f.value === primary.value)?.label)
  const conflict = computed(() => {
    if (props.parent?.scope && props.parent.scope.version !== source?.version) return '请先切换到上级实际采用的版本'
    if (personal && (!source || !initial.length)) return '请先选择有效的验收条件'
    if (initial.length && !ids.value.length) return '请保留至少一条验收条件，或恢复原选'
    if (canAccept.value && fields.value.needsAcceptance && !ids.value.length) return '请补充要签收的验收条件，或取消业务签收'
    if (ids.value.length > 200) return '每次最多处理 200 条验收条件，请缩小范围'
    if (ids.value.length !== acs.value.length || acs.value.some((c) => removed(c) || !c.frRefs?.length))
      return '存在未核实或已移出的条款，请检查编号'
    if (mentionedAC.value.some((i) => !ids.value.includes(i))) return '正文含本次范围以外的 AC，请修改编号或恢复条款'
    if (explicit.value.length > 1) return '请在正文中只指定一个主需求'
    if (explicit.value.length && ids.value.length && !common.value.includes(explicit.value[0]))
      return explicit.value[0] + ' 未关联全部条款，请移除正文中的需求编号，再选择主需求'
    if (explicit.value.length && explicit.value[0] !== primary.value) return '正文中的需求编号与主需求不符，请修改'
    if (primary.value && !primaryLabel.value) return '所选需求不可用，请核对需求编号'
    if (!bound.value && /规格|\bspec\b|旧版/i.test(text.value)) return '涉及规格，请指定完整的 FR 或 AC 编号'
    if (/旧版|上版|历史版本/.test(text.value) && !source?.notices.includes('已核实历史版本'))
      return '旧版有歧义，请先核实原版本和全部条款'
    return ''
  })
  const needsPrimary = computed(() => bound.value && !primaryLabel.value && !brief.value)
  const issue = computed(() => {
    if (conflict.value) return conflict.value
    if (!draft.value.title.trim()) return personal ? '请填写计划名称' : '请填写交付目标'
    if (!draft.value.product.trim()) return personal ? '请填写计划说明' : '请填写预期成果'
    if (brief.value) return ''
    if (!personal && initial.length && /(?:^|[，。；、\s]|请|并|直接|立即|然后|同时|帮我|需要)(?:实现|修复|开发|提交|发布|推送|部署|写入|修改(?:代码|文件)|自动(?:执行|签收)|确认验收通过)/.test(text.value))
      return '本次验收交办仅限只读，请移除写入、发布或扩大权限的要求'
    if (needsPrimary.value) return '请选择主需求'
    if (!personal && props.team && !channels.value.length) return '请先在频道设置中开启当前团队的同步'
    if (checking.value) return '正在核对频道工程…'
    if (projectError.value) return projectError.value
    if (mapping.value && !projects.value.length) return '频道没有可用工程，请更换频道或检查同步设置'
    const f = fields.value
    if (!f.projects.length || f.projects.some((id) => !projects.value.some((p) => p.id === id))) return '请选择可用的执行工程'
    if (!personal && (props.team || f.channel) && !channels.value.some((c) => c.id === f.channel)) return '请选择可用的交办频道'
    if (!personal && !props.board.members.some((m) => m.id === f.owner && m.roles.includes('manage')))
      return '请选择有权限的负责人'
    return ''
  })
  return {
    personal,
    brief,
    source,
    initial,
    purposes,
    purpose,
    transferred,
    projects,
    channels,
    draft,
    fields,
    transfer,
    ids,
    rows,
    acs,
    common,
    options,
    primary,
    primaryLabel,
    include,
    bound,
    canAccept,
    conflict,
    mapping,
    checking,
    projectError,
    reload,
    toggleProject,
    issue,
  }
}
