import { computed, nextTick, onUnmounted, ref, watch } from 'vue'

import { useRoute, useRouter } from 'vue-router'

export const panels = {
  scope: '规格', clauses: '规则与验收', content: '待确认事项', checks: '生命周期',
  analysis: '下一步与依据', resources: '关联资源', development: '研发关联',
  delivery: 'Bot 工程任务', history: '变更历史', settings: '设置',
}
export type Panel = keyof typeof panels
export const scenes = { first: '首次采用', change: '增量变更', verify: '验收结案', done: '完成后' }
export type Scene = keyof typeof scenes
export type Area = Panel | 'home' | 'draft' | 'team'
export type Command = 'adopt' | 'start' | 'expand' | 'keep' | 'tag' | 'prove' | 'sign' | 'return' | 'fix' | 'target' | 'restore' | 'unknown' | 'discard' | 'invalid'
export type Review = '等候实测' | '待签收' | '已签收' | '已退回' | '待复签'
export interface Request { type: Command; index?: number; text?: string }
export const tagExample = '允许清空标签，清空后回焦，提交时仍校验必填。'
export const automatic = [
  '列表仅显示可见患者', '翻页保留筛选条件', '无结果显示空列表', '重复提交只保存一次',
  '无权编辑时拒绝保存', '编辑后返回列表', '失败保留输入', '必填标签为空时禁止提交',
  '主管只能导出本人负责的患者', '拒绝其他成员的数据导出',
]
const initial = (scene: Scene) => {
  const first = scene === 'first'
  const done = scene === 'done'
  const verify = scene === 'verify'
  return {
    version: first ? 0 : scene === 'change' ? 3 : 4,
    started: !first, closed: done, exportIn: !first, team: verify || done,
    risk: scene === 'change', tag: verify || done,
    tagDraft: false,
    draft: first ? '导出范围待讨论，先比较仅本人和本组两种方案。' : '导出时能否自行选择列，并记住上次的选择？',
    missing: [] as number[], lost: false, unknown: false, target: done,
    reviews: Array<Review>(2).fill(done ? '已签收' : first ? '等候实测' : '待签收'),
    reasons: ['', ''],
    log: first ? [['探索', '列表与编辑已对齐，导出权限尚未决定。']] :
      [[done ? 'V4' : verify ? 'V4' : 'V3', done ? '指定测试环境验证通过，本轮已自动结案。' : verify ? '10 项客观实测通过，等待两项体验签收。' : '已收到扩大导出范围的要求，等待确认数据后果。'],
        ['V3', '已采用列表、编辑及本人范围导出。']]
  }
}
function defaults() {
  return { first: initial('first'), change: initial('change'), verify: initial('verify'), done: initial('done') }
}
const cacheKey = 'prototype:yss-spec-incremental:20261215:1'
export function useScenario() {
  const storageProblem = ref(false)
  const cases = ref(defaults())
  const keys = Object.keys(scenes) as Scene[]
  const stale = ref(new Set<Scene>())
  const baseline = new Map<Scene, string | null>()
  const keyFor = (key: Scene) => cacheKey + ':' + key
  // Keep the former combined snapshot as a read-only fallback for existing demos.
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(keyFor(key))
      baseline.set(key, raw)
      const saved = raw === null ? JSON.parse(localStorage.getItem(cacheKey) || '{}')?.[key] : JSON.parse(raw)
      if (saved && Array.isArray(saved.log) && saved.reviews?.length === 2 && typeof saved.draft === 'string') {
        cases.value[key] = { ...initial(key), ...saved }
      }
    } catch { storageProblem.value = true }
    watch(() => cases.value[key], value => {
      if (!current(key)) return
      try {
        const raw = JSON.stringify(value)
        localStorage.setItem(keyFor(key),raw)
        baseline.set(key,raw)
      } catch { storageProblem.value = true }
    }, {deep:true})
  }
  function current(key: Scene) {
    try {
      if (baseline.has(key) && localStorage.getItem(keyFor(key)) !== baseline.get(key)) stale.value.add(key)
    } catch { storageProblem.value = true }
    return !stale.value.has(key)
  }
  function checkUpdates(event: StorageEvent) {
    for (const key of keys) if (!event.key || event.key === keyFor(key)) current(key)
  }
  window.addEventListener('storage', checkUpdates)
  onUnmounted(() => window.removeEventListener('storage', checkUpdates))
  const route = useRoute()
  const router = useRouter()
  const scene = computed<Scene>(() => typeof route.query.demo==='string' && Object.hasOwn(scenes,route.query.demo) ? route.query.demo as Scene : 'change')
  const area = computed<Panel>(() => {
    const t = route.query.tab
    if (t==='lifecycle' || (route.path.startsWith('/specs/team/') && t!=='clauses' && t!=='analysis')) return 'checks'
    return typeof t==='string' && Object.hasOwn(panels,t) ? t as Panel : 'scope'
  })
  const role = ref<'owner'|'reviewer'|'reader'>('owner')
  const readonly = computed(()=>role.value!=='owner')
  const reviewer = computed(()=>role.value==='reviewer')
  const maySign=(index:number)=>!readonly.value || (reviewer.value && index===0)
  const roleKey = cacheKey + ':readonly'
  try { const stored=sessionStorage.getItem(roleKey);role.value=stored==='reviewer'?'reviewer':stored==='true'||stored==='reader'?'reader':'owner' } catch { /* 仅当前页面 */ }
  watch(role, value => {
    try { sessionStorage.setItem(roleKey,String(value)) } catch { /* 仅当前页面 */ }
  })
  const conflicted = computed(() => stale.value.has(scene.value))
  const canEdit = () => !readonly.value && current(scene.value)
  const notice = ref('')
  function locate(id: string) {
    nextTick(() => requestAnimationFrame(() => {
      const el = document.getElementById(id)
      if (!el) return
      el.focus({preventScroll:true})
      el.scrollIntoView({block:id === 'tag-dependencies' || id.startsWith('review-') ? 'center' : 'nearest'})
    }))
  }
  function backTo(path:'/specs'|'/workbench'){
    const from=route.query.return
    return typeof from==='string' && from.split('?')[0]===path ? from : path
  }
  function navigate(to: Area, id = '', replace = false) {
    const team = to==='team' || (to==='clauses' && route.path.startsWith('/specs/team/'))
    const panel = to==='team' ? 'checks' : to==='draft' ? 'scope' : to
    const tab = panel==='scope' ? 'overview' : panel==='checks' ? 'lifecycle' : panel
    const source = route.path.startsWith('/specs/') ? route.query.return : route.fullPath
    const query = {
      demo:scene.value, tab, return:source || '/specs',
      draft:to==='draft' ? '1' : undefined, focus:id || undefined,
      round:panel==='checks' && s.value.started ? '1' : undefined,
      item:id.startsWith('review-') ? 'AC-'+(11+Number(id.slice(7))) : id.startsWith('AC-') ? id : undefined,
    }
    const target = to==='home' ? '/workbench' : {path:team?'/specs/team/patient':'/specs/patient',query}
    void (replace ? router.replace(target) : router.push(target)).then(()=>{if(id && !id.startsWith('FR-')) locate(id)})
  }
  const s = computed(() => cases.value[scene.value])
  const hasDraft = computed(() => Boolean(s.value.draft || s.value.tagDraft))
  const status = computed(() => s.value.closed ? '已完成' : s.value.started ? '进行中' : '探索中')
  const objective = computed(() => {
    const list = automatic.slice(0, s.value.exportIn ? 10 : 8)
    if (s.value.team) list.splice(8,2,'主管可导出本组患者的约定字段','拒绝跨组导出和未授权字段')
    return list
  })
  const experiences = computed(() => [s.value.tag ? '更换标签保留位置，清空后回焦' : '编辑标签后保留当前位置','从详情返回时保留列表筛选'])
  const rules = computed(()=>[
    {id:'FR-01',title:'患者列表',body:'按可见范围查询，从详情返回时保留原筛选和页码。'},
    {id:'FR-03',title:'编辑与标签',body:s.value.tag?'更换标签保留位置，清空后回焦，提交时仍校验必填。':'可修改标签，提交时校验必填。'},
    ...(s.value.exportIn?[{id:'FR-06',title:'数据导出',body:s.value.team?'主管可导出全组的患者编号和标签，跨组拒绝。':'只能导出本人负责的患者编号和标签。'}]:[])
  ])
  const total = computed(() => s.value.version ? objective.value.length + 2 : 0)
  const machine = computed(() => s.value.started ? objective.value.filter((_, i) =>
    !s.value.missing.includes(i) && !(s.value.unknown && i === 7)).length : 0)
  const effectiveReviews = computed(() => s.value.reviews.map((r, i) =>
    s.value.unknown && i === 0 && r !== '已退回' ? '待核对' : r))
  const signed = computed(() => effectiveReviews.value.filter(v => v === '已签收').length)
  const count = computed(() => machine.value + signed.value)
  const pending = computed(() => effectiveReviews.value.filter(v => ['待签收','待复签'].includes(v)).length)
  const returned = computed(() => s.value.reviews.includes('已退回'))
  const assigned = computed(()=>effectiveReviews.value.filter((r,i)=>maySign(i)&&['待签收','待复签'].includes(r)).length)
  const issues = computed(() => reviewer.value?Number(!!assigned.value):Number(s.value.risk) + Number(s.value.unknown) + Number(s.value.lost) +
    Number(!!pending.value) + Number(returned.value))
  function log(message: string) {
    const v = s.value.version
    s.value.log.unshift([v ? 'V' + v : '探索', message])
    notice.value = message
  }
  function finish() {
    const v = s.value
    if (v.started && !v.closed && v.target && !v.risk && !v.unknown && count.value === total.value) {
      v.closed = true
      log('全部必验项通过，指定测试环境已验证。本轮已自动结案。')
    }
  }
  function act({type,index = 0,text = ''}: Request) {
    const v = s.value
    notice.value = ''
    if (['sign','fix','return'].includes(type) && (area.value!=='checks' || route.query.round!=='1')) return
    if (readonly.value && !(['sign','return'].includes(type) && maySign(index))) { notice.value = '当前视角无权处理该项。'; return }
    if (!current(scene.value)) return
    if (type === 'discard') { v.tagDraft = false; v.draft = ''; notice.value = '已放弃草稿，原有决定不变。'; return }
    if (v.closed) {
      if (type === 'invalid' && !v.lost) {
        v.lost = true; v.missing = [0]
        log('AC-01 的受测候选不匹配，已撤下该项自动通过结论。原结案留史，未重开写入。')
      }
      if (type === 'restore' && v.lost) {
        v.lost = false; v.missing = []
        log('已补核原候选的有效凭证。沿用原结案记录。')
      }
      return
    }
    if (!v.version && type === 'adopt') {
      v.version = 1
      locate('start-round')
      log('负责人采用列表、编辑、对应验收和原型。导出未纳入，尚未启动研发。')
      return
    }
    if (!v.started && v.version && type === 'start') {
      v.started = true; v.missing = objective.value.map((_,i) => i)
      navigate('checks')
      log('已模拟取得研发授权并开轮。只执行列表和编辑。')
      return
    }
    if (!v.started) return
    const change = (items: number[]) => {
      v.version++
      v.missing = Array.from(new Set([...v.missing, ...items]))
      v.target = false
    }
    switch(type) {
      case 'expand':
        if (!v.risk) return
        v.risk = false; v.team = true
        change([8,9])
        log('负责人认可导出后果，已合并权限和验收变化。旧导出任务暂停，AC-09、10 待复验。')
        break
      case 'keep':
        if (!v.risk) return
        v.risk = false
        log('负责人撤回扩权要求，继续仅导出本人范围。采用版本不变。')
        break
      case 'tag':
        if (v.tag || v.unknown) return
        v.tag = true
        v.tagDraft = false
        change([7])
        navigate('scope', 'adopted')
        v.reviews[0] = ['已退回','待复签'].includes(v.reviews[0]) ? '已退回' : '等候实测'
        log('已依明确指令一次更新标签规则、原型和验收。AC-08、11 需要重新核对。')
        break
      case 'unknown':
        v.unknown = !v.unknown
        log(v.unknown ? '标签依赖不明，AC-08、11 暂不计入，暂停相关写入和结案。' : '已核实标签依赖、原证据与授权，解除该处限制。')
        break
      case 'prove': {
        const remaining = v.missing.filter(i => (i === 7 && v.unknown) || (i >= 8 && v.risk))
        const n = v.missing.length - remaining.length
        if (!n) return
        v.missing = remaining
        v.reviews = v.reviews.map((r,i) => r === '等候实测' && !(i === 0 && v.unknown) ? '待签收' : r)
        log('模拟已获授权的执行者在当前范围补验 ' + n + ' 项，原任务记录保留。')
        break
      }
      case 'return':
      case 'sign':
      case 'fix': {
        if (index === 0 && v.unknown) return
        const r = v.reviews[index]
        const name = 'AC-' + (index + 11)
        if (r === '已退回' && type === 'fix' && !(index === 0 && v.missing.includes(7))) {
          v.reviews[index] = '待复签'
          log(name + ' 已按原操作补验，保留退回原因，仍需有权人复签。')
        } else if (['待签收','待复签'].includes(r) && type === 'return' && text.trim()) {
          v.target = false
          v.reviews[index] = '已退回'; v.reasons[index] = text.trim()
          log(name + ' 被验收人退回。' + text.trim())
        } else if (['待签收','待复签'].includes(r) && type === 'sign') {
          v.reviews[index] = '已签收'
          log(name + ' 已由验收人签收。')
        }
        break
      }
      case 'target':
        if (v.target || v.missing.length || v.unknown || returned.value) return
        v.target = true
        log('已模拟收到当前候选在指定测试环境的验证依据。')
    }
    finish()
  }
  function choose(key: Scene) {
    notice.value=''
    const tab = key==='change' && cases.value[key].risk ? 'content' : key==='verify' ? 'lifecycle' : 'overview'
    void router.push({path:'/specs/patient',query:{demo:key,tab,round:tab==='lifecycle'?'1':undefined}})
  }
  function reset() {
    if (readonly.value || !keys.every(current)) return
    cases.value = defaults()
    choose('change'); notice.value = '四个场景均已恢复初始数据。'
  }
  return { backTo, role, reviewer, maySign, assigned, scene, rules, area, hasDraft, canEdit, conflicted, stale, navigate, locate, readonly, notice, storageProblem, s, status, objective, experiences, total, count, machine, effectiveReviews, signed, pending, returned, issues, act, choose, reset }
}
export type Model = ReturnType<typeof useScenario>
