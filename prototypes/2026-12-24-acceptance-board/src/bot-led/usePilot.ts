import { computed, onUnmounted, ref } from 'vue'
import { clauses, type Clause } from './sample'

export const cases: Record<string, string> = {
  first: '首次接手', setup:'仅有规格工程', ready: '日常复验', bug: '发现缺陷', missing: '缺少实测', changed: '版本变化',
  recovery: '环境恢复',
}
export const phases = {
  review: '核对已有工作', check: '补测与独立复核', wait: '待你决定', repair: '隔离修复与联调',
  offline: '等待环境恢复',
  verifyCopy:'重新核对受测副本', test: '补验保存结果', recheck: '写回后复验', passed: '已通过', demo: '仅演示进度', pause: '已暂停', stop: '已停止',
}
type Active = 'review' | 'check' | 'repair' | 'test' | 'recheck' | 'verifyCopy'
type TimedStage = Active | 'offline'
type Stage = keyof typeof phases
type Event = { title:string; body:string }
export type Unit = { stage: Stage; task:number; saved?:TimedStage; written?:true; tested?:true; reused?:true; events:Event[] }
export function isActive(stage?:Stage): stage is Active {
  return !!stage && ['review','check','repair','test','recheck','verifyCopy'].includes(stage)
}
export const examples = [
  ['桌面前端', 'scrm-frontend'], ['移动前端', 'scrm-frontend-mobile'], ['后端服务', 'scrm-backend'],
]

// 与 sample.ts 中 FR-01 各条的 checks 顺序对应。其余条款只演示批量进度。
const observations: Partial<Record<string,string[]>> = {
  'AC-01': [
    '有新增资格的员工留空跟进人或选择已失效员工，提交后均保留草稿，焦点回到跟进人字段。',
    '改选有效员工甲后保存，新联系人归员工甲，未进入公海。',
  ],
  'AC-02': [
    '同单位原始手机号相同才提示重复。号码首尾加空格、格式不同或同值座机均未触发提示。',
    '返回修改时草稿、原联系人和关联资料仍在。换成非重复号码可正常保存。',
    '重新提交时按当前号码判重，跟进人失效时阻止确认。改选有效员工并明确确认后独立新增，核对经过可查。',
    '桌面端、移动端和后端保存结果一致，原旅程与详情未变。导航失败后重试仍打开同一条记录。',
  ],
  'AC-16': [
    '新增联系人和新增患者两处表单都修改了草稿，分别用取消、Esc 和关闭触发退出确认。',
    '两处表单均按选择保留或放弃草稿，退出后焦点回到各自的新增入口。',
    '分别重新进入两处表单，选择保留的草稿可见，选择放弃的内容未恢复。',
  ],
}

export function usePilot() {
  const scenario = ref('first')
  const linked = ref(false)
  const units = ref<Record<string,Unit>>({})
  const timers = new Map<string,number>()
  let next = 6
  const unit = (c:Clause) => units.value[c.id]
  const stage = (c:Clause) => unit(c)?.stage
  const passed = (c:Clause) => stage(c)==='passed'
  const active = (c:Clause) => isActive(stage(c))
  const offline = (c:Clause) => stage(c)==='offline'
  const offlineRows = computed(()=>clauses.filter(offline))
  const todo = (c:Clause) => !unit(c)
  const waiting = computed(()=>clauses.filter(c=>stage(c)==='wait'))
  const moving = computed(()=>clauses.filter(active))
  const completed = computed(()=>clauses.filter(passed))
  const paused = (c:Clause) => ['pause','stop'].includes(stage(c))
  const count = (rows:Clause[]) => rows.filter(passed).length
  const human = computed(()=>[2,3,4,5].map(number=>({
    number, rows:clauses.filter(c=>c.work===number && !unit(c)),
  })).filter(t=>t.rows.length))
  function outcome(c:Clause){
    if (passed(c)) return '已通过'
    if (c.id==='AC-02' && scenario.value==='bug' && unit(c)?.events.some(e=>e.title==='判重不符合约定')) return '未通过'
    return '未验证'
  }
  function label(c:Clause){
    return unit(c) ? phases[stage(c)] : c.work ? '人工跟进' : '待接手'
  }
  const alert = computed(()=>{
    if(scenario.value==='bug') return {
      title:'重复手机号判重有误，是否允许修复？',summary:'后端忽略了号码两端的空格，导致两个不同的原始号码被判成重复。',
      detail:'只允许改动 scrm-backend 中的示例文件 ContactMatcher.java。隔离修复，联调通过再写回本机并复验。写回后最多返修 3 轮，不提交、不推送、不部署。',
      yes:'仅允许本次修复并复验',
    }
    if(scenario.value==='changed') return {
      title:'受测代码已变化，需要重新核对',summary:'判重后端从 contact-base 换成 contact-next。旧观察未覆盖新副本，AC-02 需重新验收。其余条款不受影响。',
      detail:'主责 Bot 已找到新的本机副本 scrm-backend（演示分支 contact-next）。只读核对这份副本并在已许可的隔离环境重新验收，保留原任务和旧记录。',
      yes:'确认新副本并重新验收',
    }
    return {
      title:'还需要验证重复确认后的保存结果',summary:'已验证重复提醒。还需新增一条测试联系人，检查保存后的记录和核对经过。',
      detail:'仅限本次 AC-02。在隔离测试环境用虚拟号码创建一条测试记录，验证后清理。不访问生产数据，不修改源代码。',
      yes:'允许写入测试数据并补验',
    }
  })
  function clear(){ timers.forEach(t=>window.clearTimeout(t));timers.clear() }
  onUnmounted(clear)
  function init(key:string){
    clear()
    scenario.value=key
    linked.value=!['first','setup'].includes(key)
    units.value={}
    next=6
  }
  function log(u:Unit,title:string,body:string){ u.events.push({title,body}) }
  function run(c:Clause,s:TimedStage){
    const u=unit(c)
    u.stage=s
    window.clearTimeout(timers.get(c.id))
    const delay=s==='offline'?11000:s==='check'?2250:1650
    const timer=window.setTimeout(()=>{
      if(timers.get(c.id)!==timer) return
      timers.delete(c.id)
      if(unit(c)!==u || u.stage!==s) return
      const points=observations[c.id]
      if(s==='review'){
        if(scenario.value==='recovery' && c.id==='AC-01' && points?.length===c.checks.length){
          points.forEach((body,i)=>log(u,'已有模拟观察 '+(i+1)+'/'+points.length,body))
          log(u,'复用独立验收 Bot 的模拟复核回执','规格版本、受测组合和隔离环境一致。已有回执确认 '+points.length+' 组观察全部通过，本次未重测或重复派发复核。')
          u.reused=true
          u.stage='passed'
          return
        }
        if(points) log(u,'核对实现','已比对规格、原任务和现有检查，缺少本次组合的完整实测。')
        if(scenario.value==='recovery' && c.id==='AC-02'){
          log(u,'隔离环境暂不可用','最近一次连接未成功，尚未开始补测。已保留任务 #'+u.task+' 的委托范围，环境恢复后自动核对任务和许可。')
          return run(c,'offline')
        }
        return run(c,'check')
      }
      if(s==='offline'){
        if(!linked.value || u.task!==c.work){
          halt([c],true)
          log(u,'无法接续原任务','原任务或隔离验收许可已变化，未派发补测。')
          return
        }
        log(u,'隔离环境已恢复','已核实原任务 #'+u.task+' 和隔离验收许可仍有效。仅在原单上继续补测 '+c.id+'，不重复已完成的检查。')
        return run(c,'check')
      }
      if(!points){
        log(u,'仅演示批量进度','未提供逐项观察或独立复核记录。本条仍为未验证，不计入验收通过。')
        u.stage='demo'
        return
      }
      if(s==='check' && c.id==='AC-02' && ['bug','missing','changed'].includes(scenario.value)){
        u.saved=undefined
        u.stage='wait'
        if(scenario.value==='changed'){
          log(u,'旧副本 contact-base · 模拟观察','同单位相同手机号提示重复，首尾加空格未提示。确认后独立新增，核对经过可查。旧结论为通过。')
          log(u,'受测副本变化',alert.value.summary)
        }else if(scenario.value==='bug'){
          log(u,'判重不符合约定','模拟反例（已脱敏）· 同单位已有手机 138****0001。有新增资格的员工选有效跟进人，在同一号码首尾各加一个半角空格后提交。预期不提示重复，模拟实测却提示重复，未保存。')
        }else{
          log(u,'保存场景缺证据','预置样本中同号会提示重复。尚无新增测试记录的许可，未写入或清理数据，独立新增和留痕仍待验证。')
        }
        return
      }
      if(s==='repair'){
        log(u,'候选联调通过','隔离修复后按原始手机号判重。重放反例时首尾加空格不再误报，同号仍提示重复。独立验收 Bot 已复核候选。')
        log(u,'模拟写回本机','仅写回 scrm-backend 的 ContactMatcher.java，等待写回后复验。未提交、推送或部署。')
        u.written=true
        return run(c,'recheck')
      }
      if(s==='verifyCopy') log(u,'已核对新副本','只读核对 scrm-backend 的 contact-next，沿用原桌面端和移动端。以下观察均来自新组合。')
      points.forEach((body,i)=>log(u,'模拟观察 '+(i+1)+'/'+points.length,body))
      if(s==='test'){
        u.tested=true
        log(u,'补验保存场景','仅第 3、4 组使用本次获准新增的 1 条虚拟联系人。核对保存、留痕和导航重试后已清理该记录。')
      }
      if(s==='recheck') log(u,'写回后复验通过','在写回后的本机副本重放空格反例，未再误报。其余判重与保存场景均符合约定。')
      log(u,'独立验收 Bot 复核通过','已对照本次受测副本和 '+c.checks.length+' 组核查点逐项复核模拟观察。'+(u.written?'仅写回已授权的判重文件。':'未修改源代码。'))
      u.stage='passed'
    },delay)
    timers.set(c.id,timer)
  }
  function start(rows:Clause[]){
    if (!rows.some(todo)) return
    linked.value=true
    for(const c of rows){
      if(!todo(c)) continue
      units.value[c.id]={task:c.work??next++,stage:'review',events:[]}
      log(unit(c),c.work?'接续任务 #'+c.work:'已安排核查',c.id+' · '+c.title+'。仅处理本次选定范围。')
      log(unit(c),'核对本次权限 · 模拟','工程只读，仅执行已许可的隔离检查。保存效果在预置虚拟样本内模拟。新增测试记录或修改源码均须另行确认。')
      run(c,'review')
    }
  }
  function approve(c:Clause){
    if(stage(c)!=='wait') return
    log(unit(c),'已确认本次范围',alert.value.yes+'。'+alert.value.detail)
    run(c,scenario.value==='bug'?'repair':scenario.value==='changed'?'verifyCopy':'test')
  }
  function halt(rows:Clause[],stop=false){
    for(const c of rows){
      const u=unit(c)
      if(!u) continue
      if(isActive(u.stage) || u.stage==='offline') u.saved=u.stage
      else if(!stop || !['wait','pause'].includes(u.stage)) continue
      window.clearTimeout(timers.get(c.id))
      timers.delete(c.id)
      u.stage=stop?'stop':'pause'
      log(u,phases[u.stage],u.written?'保留本机改动，尚待复验。':'已保留原任务和实测记录。')
    }
  }
  function resume(rows:Clause[]){
    for(const c of rows){
      if(!paused(c)) continue
      const u=unit(c)
      if(u.saved==='offline'){
        log(u,'恢复环境检查','继续等待隔离环境可用。补测前会重新核对原任务和许可。')
        run(c,'offline')
        continue
      }
      log(u,'核对原任务','已重核本次允许的动作，沿用原编号和已完成的检查。')
      if(!u.saved || (u.stage==='stop' && ['repair','test','verifyCopy'].includes(u.saved))){
        u.stage='wait'
        continue
      }
      run(c,u.saved)
    }
  }
  return {scenario,linked,units,unit,stage,active,offline,offlineRows,todo,passed,paused,count,human,waiting,moving,completed,
    outcome,label,alert,init,start,approve,halt,resume}
}
