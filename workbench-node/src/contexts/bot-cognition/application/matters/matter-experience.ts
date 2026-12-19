import { isolatedProof, isolatedReview } from '../../../../protocol/contracts/bot-channel-plan.js'
import { deliveryIdentity, experienceItems, localApplicationUrl, type ExperienceCommand, type ExperienceState } from '../../../../protocol/contracts/bot-matter-experience.js'
import type { ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import { MatterFeedbackService, type ExperienceRuntime } from './matter-feedback.js'
import type { MatterRuntimePorts } from './matter-runtime-ports.js'
import { conflict, denied, uniqueId } from './matter-state.js'

type Instance = {
  key: string
  info: NonNullable<ExperienceState['instance']>
  controller: AbortController
  timer?: ReturnType<typeof setInterval>
  ready?: Promise<void>
  stop?: () => Promise<void>
  stopping?: Promise<void>
}

/** Sessions and application URLs never enter the matter, a receipt, or a model prompt. */
export class MatterExperience {
  private readonly instances = new Map<string,Instance>()
  private readonly feedback: MatterFeedbackService

  constructor(private runtime: ExperienceRuntime, private ports: MatterRuntimePorts) {
    this.feedback = new MatterFeedbackService(runtime,ports)
  }

  private check(matterId:string, deliveryId:string, active:() => boolean) {
    if (!active() || this.ports.isStalled()) denied('本机体验权限已失效或服务暂不可用。')
    const m = this.runtime.service.require(matterId)
    const grant = m.isolation
    if (!grant?.application || !grant.independent || grant.applicationDigest !== grant.application.digest)
      conflict('本版没有经过实测的应用原件，可在原回执查看验收和取回变更。')
    const beforeDelivery = m.status !== 'completed'
    if (grant.revokedAt || !isolatedProof(m) || deliveryIdentity(m) !== deliveryId ||
        beforeDelivery && (grant.suspended || grant.verifying || Date.parse(grant.expiresAt) <= Date.now() ||
          m.ruleQuestion || m.writeHolds?.length || ['stopping','terminated'].includes(m.status) ||
          !experienceItems(m).some(r => r.who === 'self' && r.proof && !r.observation)))
      conflict('体验条件已变化，请在原回执核对本次受测版本。')
    const ctx = this.runtime.context(m.conversationId)
    if (ctx.channelReadOnly || ctx.channelId !== m.channelId || ctx.projectId !== m.projectId)
      denied('原频道或绑定工程的本机运行权限已变化。')
    const review = isolatedReview(m)!
    this.runtime.assertRecipient(m,review.reviewer.assistantId,review.reviewer.projectId)
    const files = m.evidence.find(e => e.id === m.checks[0]?.evidenceId)?.files
    for (const ref of review.inputs) {
      const writer = m.plan?.steps.find(s => s.write && s.projectId === ref.projectId)
      if (writer) this.runtime.assertRecipient(m,writer.assistantId,ref.projectId)
      const paths = files?.filter(f => f.projectId === ref.projectId).map(f => f.path) ?? ref.allowedFiles
      if (!this.runtime.mayShareFiles(review.reviewer.assistantId,ref.projectId,paths) ||
          writer && !this.runtime.mayShareFiles(writer.assistantId,ref.projectId,paths))
        denied('原工程访问范围已变化。')
    }
    return m
  }

  private forget(row:Instance) {
    clearInterval(row.timer)
    if (this.instances.get(row.key) === row) this.instances.delete(row.key)
  }

  private stop(row:Instance) {
    if (row.stopping) return row.stopping
    delete row.info.url
    row.info.state = 'stopping'
    row.controller.abort()
    row.stopping = (async () => {
      await row.ready?.catch(() => undefined)
      try {
        await row.stop?.()
        this.forget(row)
      } catch {
        row.info.state = 'unknown'
        row.stopping = undefined
        conflict('本机体验退出结果尚未确认，请重新检查，暂不重复启动。')
      }
    })()
    return row.stopping
  }

  private async start(key:string, m:ChannelMatter, deliveryId:string, active:() => boolean) {
    const check = () => this.check(m.id,deliveryId,active)
    const current = check()
    const prior = this.instances.get(key)
    if (prior) {
      if (prior.controller.signal.aborted) conflict('上次体验正在退出或退出结果待核对。')
      await prior.ready
      return
    }
    const expires = Date.now() + 30 * 60_000
    const row:Instance = {
      key, controller:new AbortController(),
      info:{ id:uniqueId(),state:'preparing',expiresAt:new Date(expires).toISOString() },
    }
    this.instances.set(key,row)
    row.timer = setInterval(() => {
      if (row.controller.signal.aborted) return
      try {
        if (Date.now() < expires && check()) return
      } catch { /* Losing access also closes already-open browser tabs. */ }
      void this.stop(row).catch(() => undefined)
    },3000)
    row.timer.unref()
    row.ready = (async () => {
      const run = await this.runtime.isolation.launch(current,row.controller.signal)
      row.stop = () => run.stop()
      void run.closed.then(() => {
        if (!row.controller.signal.aborted) this.forget(row)
      },() => this.stop(row)).catch(() => undefined)
      if (row.controller.signal.aborted || Date.now() >= expires) conflict('本次体验已取消或超时。')
      check()
      if (!localApplicationUrl(run.url)) conflict('未取得本机隔离体验入口。')
      row.info.state = 'ready'
      row.info.url = run.url
    })()
    try { await row.ready } catch (error) {
      await this.stop(row)
      throw error
    }
  }

  async command(m: ChannelMatter, deliveryId:string, input:ExperienceCommand, session:string,
    operator:string, active:() => boolean):Promise<ExperienceState> {
    const key = [session,m.id,deliveryId].join('/')
    let result:Pick<ExperienceState,'notice' | 'audience'> = {}
    if (input.action === 'stop') {
      const row = this.instances.get(key)
      if (row && row.info.id !== input.instanceId) conflict('本窗口的体验已结束，未停止新实例。')
      if (row) await this.stop(row)
      result.notice = '体验已停止'
    } else {
      if (!active()) denied('本机权限已失效。')
      if (deliveryIdentity(m) !== deliveryId) conflict('当前回执与打开时的版本不一致，请核对。')
      if (input.action === 'record' || input.action === 'repair')
        result = await this.feedback.submit(m,deliveryId,input,operator,active)
      if (input.action === 'start') await this.start(key,m,deliveryId,active)
    }
    if (!active()) denied('本机权限已失效。')
    const row = this.instances.get(key)
    if (row && !row.controller.signal.aborted) {
      try { this.check(m.id,deliveryId,active) } catch (error) {
        await this.stop(row)
        throw error
      }
    }
    return { ...result,matterId:m.id, deliveryId, instance:row && { ...row.info },
      priorIssues:m.status === 'completed' ? this.feedback.priorIssues(m,deliveryId) : undefined,
      messages:m.status === 'completed' ? this.feedback.list(m,deliveryId) : [] }
  }

  async close() {
    await Promise.allSettled([...this.instances.values()].map(row => this.stop(row)))
  }
}
