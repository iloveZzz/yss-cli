import type { ExperienceDestination } from '../../../protocol/experience.js'
import type { ReaderClause, SpecReader } from '../../../protocol/spec-reader.js'
import { safeText } from '../worktree/verification-sources.js'
import { scenarioIntent, type ScenarioPlan } from './verification-scenario.js'
import { inferJourney, type ApiHarness, type JourneyService } from './scenario-journey.js'
import type { ExperienceWeb } from './experience-web.js'
import { type InventoryProject } from './generated-inventory.js'
import { readEntry } from './scenario-catalog.js'
import { ServiceProblem } from './service-profile.js'
import { discoverExperienceApi, type AppBackend } from './experience-target.js'

export type StaffData=JourneyService['input']|{feature:'samples'}
export type StaffBackend={kind:'staff';project:string;fixture:ApiHarness;data:StaffData}
export type ExperiencePlan={web:ExperienceWeb;api?:StaffBackend|AppBackend;destination:ExperienceDestination}
export type ExperienceItem={ac:ReaderClause;projects:string[];scenario?:ScenarioPlan}
export type ExperienceSpec=Pick<SpecReader,'title'|'frs'>
const ambiguous='当前条件对应多个业务入口，暂时无法确定要打开的页面。'
const missing='当前工程没有可核实的业务页面。已保留实测结果，仍可按下方步骤体验。'
const safePage=/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+){0,6}$/
const staffPath=/^src\/(?:router|router\/index)\.[jt]s$/
const routeFile=/^src\/(?:(?:router|routes)\/(?:modules\/)?[\w-]+|router|routes|index|main|app|App)\.[jt]sx?$/
const read=async(p:InventoryProject,file:string)=>p.files.has(file)?await readEntry(p.root,file)??'':''

async function frontend(p:InventoryProject) {
  const routerNames=[...p.files].filter(f=>routeFile.test(f)).sort((a,b)=>a.split('/').length-b.split('/').length || a.localeCompare(b))
  const routeText=(await Promise.all(routerNames.slice(0,12).map(f=>read(p,f)))).join('\n')
  const navigation=await read(p,'src/lib/navigation.ts')
  const staff=routerNames.some(f=>staffPath.test(f)) && navigation.includes('menuPage(') &&
    (await read(p,'src/bootstrap.ts')).includes('scrmApiSession')
  const pages=new Map<string,string[]>()
  for (const [,key,title] of navigation.matchAll(/\bmenuPage\(\s*['"]([\w/-]+)['"],\s*['"]([^'"]{2,32})['"]/g))
    if (safePage.test('/'+key)) pages.set('/'+key,[title])
  for (const [,value,part] of routeText.matchAll(/\bpath\s*:\s*['"](\/?[\w/-]+)['"]([^}]{0,460})/g)) {
    const path=value.startsWith('/')?value:'/'+value
    if (!safePage.test(path) || /\/(?:auth|login|logout|callback)(?:\/|$)/i.test(path)) continue
    const labels=Array.from(part.matchAll(/\b(?:title|label|name|workspaceLabel)\s*:\s*['"]([^'"]{2,40})['"]/g),m=>m[1])
    pages.set(path,[...new Set([...(pages.get(path)??[]),...labels])])
  }
  const vite=[...p.files].some(f=>/^vite\.config\.[cm]?[jt]s$/.test(f)) ||
    /"vite"\s*:/.test(await read(p,'package.json'))
  const hash=/\b(?:createWebHashHistory|createHashRouter)\s*\(|<HashRouter\b/.test(routeText)
  return {p,staff,pages,vite,hash}
}
type Frontend=Awaited<ReturnType<typeof frontend>>

function choosePath(web:Frontend,text:string,requested?:string) {
  if (requested && web.pages.has(requested)) return requested
  const ranked=[...web.pages].map(([path,labels])=>{
    const explicit=new RegExp('(?:^|[\\s「“\x60(（]|打开|进入|访问)'+path+'(?![\\w/-])').test(text)
    let score=explicit?100:0
    for (const label of labels) {
      const plain=label.replace(/(?:管理|列表|页面)$/,'')
      if (text.includes(label)) score=Math.max(score,label.length+10)
      else if (plain.length>=2 && text.includes(plain)) score=Math.max(score,plain.length)
    }
    return {score,path}
  }).filter(r=>r.score>0).sort((a,b)=>b.score-a.score)
  if (ranked.length>1 && ranked[0].score===ranked[1].score) throw new ServiceProblem(ambiguous)
  return ranked[0]?.path
}

function personal(text:string,items:ReturnType<typeof scenarioIntent>[],web:Frontend,projects:InventoryProject[]) {
  const matches=items.map(i=>inferJourney(i)).filter(v=>!!v)
  if (new Set(matches.map(m=>JSON.stringify(m))).size>1) throw new ServiceProblem(ambiguous)
  const destination:ExperienceDestination={path:'/workbench',title:'工作台',hint:'已使用本轮独立测试数据登录。'}
  let data:StaffData|undefined=matches.at(0)
  const subject=text.split('\n',1)[0]
  if (!data && /通知/.test(subject) && /已读/.test(text) && /中断|重试|恢复/.test(text)) data={feature:'retry'}
  if (!data && /未关联/.test(subject) && /好友/.test(subject)) {
    const word=/(?:搜索?|昵称)[「“]([\p{L}]{1,8})[」”]/u.exec(text)?.[1]??'海'
    data={feature:'unbound',word,names:[word+'甲',word+'乙','其他好友']}
  }
  if (!data && /联系人/.test(subject) && !/好友/.test(subject) && /关注|勾选|翻页|联系人列表|联系人管理/.test(text)) {
    // Pick explicit fictitious names from the preconditions when present;
    // never import a real address book or infer a private account.
    const names=Array.from(text.matchAll(/([\p{Script=Han}][甲乙丙丁])(?=[、，。并和」的]|$)/gu),m=>m[1])
    const a=names.find(n=>n.endsWith('甲'))??'李甲'
    const word=Array.from(a)[0]
    const b=names.find(n=>n.endsWith('乙') && !n.includes(word))??(word==='王'?'赵乙':'王乙')
    data={feature:'focus',word,names:[a,b,word+'丙']}
  }
  if (!data) data={feature:'samples'}
  if (data.feature==='retry') {
    destination.title='通知中心'
    destination.reveal='notifications'
    destination.hint='打开提醒的「…」，选择「标为已读」。首次回信会中断，再点「重试原请求」。'
  } else if (data.feature==='focus') {
    const [a,b,c]=data.names
    if (/关注/.test(subject) || /关注联系人|重点关注/.test(text) && /预览/.test(text)) {
      destination.title='关注联系人'
      destination.reveal='focus'
      destination.hint='已关注'+a+'、'+b+'，未关注'+c+'。试搜「'+data.word+'」后打开完整列表。在我的联系人中切换到全部，搜「旧客」可翻页。'
    } else {
      destination.title='联系人管理'
      destination.path='/contacts'
      destination.hint='已准备'+a+'、'+b+'和'+c+'。试搜「'+data.word+'」并勾选，搜「旧客」可翻页。'
    }
  } else if (data.feature==='unbound') {
    destination.title='未关联联系人的好友'
    destination.reveal='unbound'
    destination.hint='试搜「'+data.word+'」。已准备未关联、已关联、已删除和其他员工的好友。'
  } else {
    const path=choosePath(web,subject)??choosePath(web,text)
    if (!path) throw new ServiceProblem(missing)
    destination.path=path
    destination.title=web.pages.get(path)?.[0]??'业务页面'
    destination.hint='已载入工程自带的测试数据。请按验收条件体验。'
  }
  if (!web.pages.has(destination.path) || !safeText(destination.hint)) throw new ServiceProblem(missing)
  const feature=data.feature==='samples'?'focus':data.feature
  const choices=projects.flatMap(p=>p.catalog.harnesses.flatMap(f=>f.side==='server' && f.features.includes(feature)
    ? [{project:p.project,fixture:f}] : []))
  if (choices.length!==1) throw new ServiceProblem(choices.length?ambiguous:'未找到与此页面匹配的本机服务和测试数据。')
  return {api:{kind:'staff' as const,...choices[0],data},destination}
}

// Derive both sides from this authorized Home, using the verified AC bindings
// to disambiguate a desktop and mobile app. No project, Spec or task ID is a recipe.
export async function planExperience(reader:ExperienceSpec,items:ExperienceItem[],projects:InventoryProject[]):Promise<ExperiencePlan> {
  const selected=new Set(items.flatMap(i=>i.projects))
  const intents=items.map(i=>scenarioIntent(reader,i.ac))
  const text=[reader.title,...intents.flatMap(i=>[i.title,i.instruction,...i.context.flat()])].join('\n')
  const pageFiles=new Set(items.flatMap(i=>i.scenario?.binding?.program.engine==='dom' &&
    i.scenario.binding.program.file.endsWith('.html')?[i.scenario.binding.program.file]:[]))
  if (pageFiles.size>1) throw new ServiceProblem(ambiguous)
  const page=[...pageFiles][0]??'index.html'
  if (!/^(?:[\w-]+\/)*[\w-]+\.html$/.test(page)) throw new ServiceProblem(missing)
  const possible=projects.filter(p=>p.files.has(page))
  let choices=possible.filter(p=>selected.has(p.project))
  if (!choices.length) choices=possible
  const webs=await Promise.all(choices.map(frontend))
  if (webs.length>1) {
    const exact=webs.filter(w=>choosePath(w,reader.title))
    if (exact.length===1) webs.splice(0,webs.length,exact[0])
  }
  if (webs.length!==1) throw new ServiceProblem(webs.length?ambiguous:missing)
  const web=webs[0]
  const form={project:web.p.project,vite:web.vite,page}
  if (web.staff) {
    const plan=personal(text,intents,web,projects)
    return {...plan,web:{...form,path:plan.destination.path}}
  }
  const route=choosePath(web,reader.title)??choosePath(web,text)??
    (page==='index.html' && web.pages.size===1?[...web.pages.keys()][0]:undefined)
  if (!route && web.pages.size>1) throw new ServiceProblem(ambiguous)
  const path=route?(web.hash?'/#':'')+route:page==='index.html'?'/':'/'+page
  const api=await discoverExperienceApi(projects,web.p,items,intents.map(i=>i.instruction))
  const title=route && web.pages.get(route)?.[0] || reader.title
  const hint=api?.samples.length || api?.seeds.length?'已按本版条件准备服务数据，修改仅在本次体验中有效。':
    api?'前后端已连接，本轮使用独立数据。':'已准备本机页面，本轮操作不会修改原工程。'
  return {web:{...form,path},api,destination:{path,title:safeText(title)?title.slice(0,50):'业务页面',hint}}
}
