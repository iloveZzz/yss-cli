import { isDeepStrictEqual } from 'node:util'
import { contactApi, type ExperienceApi } from './experience-host.js'
import type { ExperiencePlan, StaffData } from './experience-plan.js'
import { readResponses } from './generated-readback.js'
import { ServiceProblem } from './service-profile.js'

const unready='服务已经启动，但未读到验收所需的测试数据。请重新准备体验。'

async function read(api:ExperienceApi,signal:AbortSignal,path:string,body?:object,other=false) {
  const response=await contactApi(api,signal,path,body?'POST':'GET',body?Buffer.from(JSON.stringify(body)):undefined,{},other)
  if (response.status!==200 || response.mime!=='application/json') throw new ServiceProblem(unready)
  const value=JSON.parse(response.data.toString('utf8'))
  if (!value?.success || value.data==null) throw new ServiceProblem(unready)
  return value
}

// Verify what the page can actually read with this staff member, not just
// whether the data initialization transaction or a health endpoint succeeded.
async function staffReady(api:ExperienceApi,signal:AbortSignal,input:StaffData) {
  // These readbacks are independent. Keep the batches small on laptops
  // running an IDE, a database and background verification together.
  await Promise.all([read(api,signal,'/api/me'),read(api,signal,'/api/me',undefined,true)])
  await Promise.all([read(api,signal,'/api/workbench/bootstrap'),read(api,signal,'/api/workbench/business')])
  if (input.feature==='samples') return
  const first={pageIndex:1,pageSize:20}
  if (input.feature==='retry') {
    const r=await read(api,signal,'/api/notifications/search',first)
    if (!(r.totalCount>first.pageSize) || !Array.isArray(r.data) ||
        r.data.filter((n:{readAt?:string;category:string})=>!n.readAt && n.category==='REMINDER').length!==2)
      throw new ServiceProblem(unready)
    return
  }
  const {word,names:[a,b,c]}=input
  const expectNames=async(path:string,body:object,names:string[])=>{
    const r=await read(api,signal,path,{...first,...body})
    if (r.totalCount!==names.length || !Array.isArray(r.data) || r.data.length!==names.length ||
        names.some(n=>!r.data.some((row:{displayName:string})=>row.displayName===n))) throw new ServiceProblem(unready)
  }
  if (input.feature==='unbound') {
    const mine={statuses:['ACTIVE'],staffIds:['101'],conditions:[{fieldKey:'contactId',operator:'empty'}],
      orderBy:'addedAt',orderDirection:'DESC'}
    await Promise.all([
      expectNames('/api/friend-relations/search',mine,[a,b,c]),
      expectNames('/api/friend-relations/search',{...mine,keyword:word},[a,b]),
    ])
    return
  }
  const meta=await read(api,signal,'/api/query-definitions/CONTACT')
  if (!meta.data.displayFields?.some((f:{bindingPath:string;enabled:boolean})=>f.enabled && f.bindingPath==='/displayName'))
    throw new ServiceProblem(unready)
  const path='/api/contacts/search'
  const mine={listView:'FOCUS',ownerStaffIds:['101']}
  await Promise.all([expectNames(path,mine,[a,b]),expectNames(path,{...mine,keyword:word},[a])])
  const [old]=await Promise.all([
    read(api,signal,path,{...first,...mine,listView:'OWNED',pageIndex:2,keyword:'旧客'}),
    expectNames(path,{...mine,listView:'OWNED',keyword:word},[a,c]),
  ])
  if (!old.data.length) throw new ServiceProblem(unready)
}

export async function prepareExperienceData(api:ExperienceApi,plan:NonNullable<ExperiencePlan['api']>,
  signal:AbortSignal,check:()=>Promise<void>) {
  await check()
  if (plan.kind==='staff') return staffReady(api,signal,plan.data)
  const executed=new Set(plan.samples.flatMap(s=>s.examples.filter(e=>e.method==='POST')
    .map(e=>e.path+'\0'+JSON.stringify(e.body))))
  for (const seed of plan.seeds) {
    if (executed.has(seed.path+'\0'+JSON.stringify(seed.body))) continue
    await check()
    const r=await contactApi(api,signal,seed.path,'POST',Buffer.from(JSON.stringify(seed.body)))
    if (r.status<200 || r.status>=300 || r.mime==='application/json' && r.data.length && JSON.parse(r.data.toString())?.success===false)
      throw new ServiceProblem(unready)
  }
  for (const path of new Set(plan.seeds.filter(s=>s.readBack).map(s=>s.path))) {
    await check()
    const response=await contactApi(api,signal,path,'GET')
    if (response.status!==200 || response.mime!=='application/json') throw new ServiceProblem(unready)
    const json=JSON.parse(response.data.toString())
    const list=json?.data??json
    const rows=Array.isArray(list)?list:list?.items??list?.records??list?.rows??list?.content
    if (json?.success===false || !Array.isArray(rows)) throw new ServiceProblem(unready)
    for (const {body} of plan.seeds.filter(s=>s.path===path && s.readBack)) {
      const fields=Object.entries(body??{})
      if (!fields.length || !rows.some(row=>row && fields.every(([k,v])=>Object.hasOwn(row,k) &&
        isDeepStrictEqual(row[k],v)))) throw new ServiceProblem(unready)
    }
  }
  for (const program of plan.samples) {
    if ((await readResponses(program,api.port,signal,check)).result!=='passed') throw new ServiceProblem(unready)
  }
}
