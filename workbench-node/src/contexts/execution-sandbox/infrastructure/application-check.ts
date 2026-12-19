import { WorkbenchError, sha256 } from '../../../protocol.js'
import { newId, type WorkbenchStore } from '../../../store.js'
import { buildApplication, hash, unavailable, type Source, type Bundle, type AppPlan } from './application-build.js'
import { startApplication } from './application-host.js'
import { observe, parseRecipe } from './application-steps.js'
import { MAX_LOG_BLOB_BYTES, persistCredential } from './verifier-credential.js'
import { verifierMeasurements } from './verifier-protocol.js'
import type { StoredVerifierSpec, StoredVerifierCredential } from './verifier-types.js'
import type { VerificationInputs } from './verification-inputs.js'

type Check = {
  projectId:string; plan:AppPlan; projects:Source[]; upstream:VerificationInputs; verifier:StoredVerifierSpec
  native?:StoredVerifierCredential; steps?:unknown; reviewer:string; items:string[]; signal:AbortSignal
  recheck:()=>Promise<string>
}
export async function applicationCheck(store:WorkbenchStore,input:Check) {
  const {plan,projects,upstream,verifier,projectId,native,items}=input
  const signal=AbortSignal.any([input.signal,AbortSignal.timeout(180000)])
  const start=Date.now()
  const specDigest=upstream.manifest!.specDigest
  if (!verifier.localBrowser && (!native || native.projectId!==projectId || native.verifierId!==verifier.id ||
      native.verifierConfigDigest!==verifier.configDigest || native.upstreamDigest!==upstream.digest ||
      !native.runnerDigest || native.logTruncated || native.filterTarget || native.sideEffect.detected ||
      native.worktreeDigestBefore!==native.worktreeDigestAfter || !['passed','failed'].includes(native.status) ||
      !native.measurements?.length || native.measurements.some(m=>!items.includes(m.item) ||
        m.upstreamDigest!==upstream.digest || m.specDigest!==specDigest) ||
      native.status==='failed' && !native.measurements.some(m=>m.result==='fail')))
    unavailable('原验证器未取得本版的有效实测凭据，不能用浏览器检查替代。')
  let instructions=input.steps
  if (plan.recipe) {
    try { instructions=JSON.parse(plan.recipe) } catch { unavailable('本版独立验收配置格式无效。') }
  }
  const recipe=parseRecipe(instructions,items)
  const extra=native?.measurements??[]
  if (recipe.length+extra.length>192) unavailable('本次超过四批观察容量，请分开核验。')
  await input.recheck()
  signal.throwIfAborted()
  const bundle=await buildApplication(plan,projects,upstream,signal)
  await input.recheck()
  let observed:Awaited<ReturnType<typeof observe>>
  try { observed=await observe(bundle,recipe,signal) }
  catch(error) {
    if (error instanceof WorkbenchError) throw error
    unavailable(signal.aborted?'本次联调已超时或授权终止，结果未知。':
      '本次浏览器或检查步骤未能运行完成，请核对 Chrome、页面元素与本版环境。未归责研发。')
  }
  const rows=[...extra,...observed.results.map(({failurePath,...row})=>{
    const files=failurePath && upstream.files.filter(f=>f.path===failurePath)
    const failureFile=files && files.length===1 ? {path:files[0].path,projectId:files[0].projectId}:undefined
    return {...row,specDigest,upstreamDigest:upstream.digest,...(failureFile&&{failureFile})}
  })]
  const bytes=Buffer.from(JSON.stringify(bundle))
  const application={digest:plan.digest,artifact:sha256(bytes),recipe:hash(recipe),native:native?.id,environment:bundle.environment}
  const source=plan.recipe?'独立验收工程':'只读核对成员'
  const header=JSON.stringify({application,source,reviewer:input.reviewer,recipe,version:observed.version,
    sources:bundle.sources,inputs:upstream.digest,specDigest})
  const batches:string[]=[]
  for (let offset=0;offset<rows.length;offset+=48) {
    const batch=rows.slice(offset,offset+48).map(r=>'YSS_ACCEPTANCE '+JSON.stringify(r)).join('\n')
    if (verifierMeasurements(batch).length!==Math.min(48,rows.length-offset))
      unavailable('独立观察记录有重复或未完整采集。')
    batches.push(batch)
  }
  const logText=header+'\n'+batches.join('\n')
  if (Buffer.byteLength(logText)>MAX_LOG_BLOB_BYTES || verifierMeasurements(logText,true).length!==rows.length)
    unavailable('实测原始记录无法无损汇总，未生成不完整回执。')
  const failed=rows.some(r=>r.result==='fail')
  await input.recheck()
  signal.throwIfAborted()
  store.commitEffects({blobs:[{sha256:application.artifact,bytes}]})
  return persistCredential({store,upstream,projectId,verifier},{
    application,id:newId(),argv:['isolated-application'],runnerDigest:hash([header,native?.runnerDigest]),
    filterTarget:null,worktreeDigestBefore:upstream.digest,worktreeDigestAfter:upstream.digest,
    startedAt:new Date(start).toISOString(),finishedAt:new Date().toISOString(),durationMs:Date.now()-start,
    exitCode:failed?1:0,signal:null,status:failed?'failed':'passed',logText,
    sideEffect:{detected:false,violations:[],rollbackStatus:'not_needed',rollbackError:null},artifactPathsObserved:[],
  })
}
export function openCheckedApplication(store:WorkbenchStore,credential:StoredVerifierCredential,signal:AbortSignal) {
  const application=credential.application
  if (!application || credential.status!=='passed') unavailable('此历史版没有通过实测的可运行制品。')
  const raw=store.readArtifactBlob(application.artifact)
  if (sha256(raw)!==application.artifact) unavailable('受测应用制品不完整。')
  const bundle=JSON.parse(Buffer.from(raw).toString('utf8')) as Bundle
  if (bundle.inputs!==credential.upstreamDigest || bundle.environment!==application.environment)
    unavailable('应用原件不匹配，未切换到当前分支。')
  return startApplication(bundle,signal)
}
