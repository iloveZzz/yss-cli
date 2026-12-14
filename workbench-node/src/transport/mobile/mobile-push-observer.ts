import { terminalJobStatus } from '../../kernel/storage/history.js'
import type { ServerContext } from '../http/context.js'
import { mobileCardIdentity } from '../http/mobile-card.js'
import type { MobilePushDispatcher } from './mobile-push-dispatcher.js'

/** One subscription per host. Route probes and handovers must not duplicate notifications. */
export class MobilePushObserver {
  private readonly observedJobPushState = new Map<string, string>()

  constructor(
    private readonly ctx: ServerContext,
    private readonly pushDispatcher: MobilePushDispatcher,
    private readonly notifyHumanHandoffMask: (
      conversationId: string,
      jobId: string,
      reason: string,
    ) => Promise<void>,
  ) {}

  subscribe() {
    return this.ctx.bus.onAny((evt) => {
      if (evt.recordKind === 'botChannelMatter' && evt.aggregateId) void this.inspectMatter(evt.aggregateId)
      else if (evt.kind === 'job' && evt.jobId) {
        void this.inspectJobForPush(evt.jobId)
      } else if (evt.kind === 'mandate' && evt.aggregateId) {
        void this.inspectMandateForPush(evt.aggregateId)
      }
    })
  }

  private async inspectMatter(id: string) {
    const find = () => this.ctx.botMatters.service.list().find((m) => m.id === id)
    const key = 'matter:' + id
    try {
      const m = find()
      if (!m || m.status !== 'completed' || this.observedJobPushState.has(key)) return
      const view = this.ctx.bots.conversation(m.conversationId)
      const job = [...view.rounds]
        .reverse()
        .find(
          (r) => (r.bot as Record<string, unknown>)?.matterId === id && terminalJobStatus(String(r.status)),
        )
      if (!job || view.conversation.delegationIsolated) return
      this.observedJobPushState.set(key, m.status)
      const out = await this.pushDispatcher.dispatchEvent({
        category: 'finished',
        pendingCount: 0,
        conversationId: m.conversationId,
        jobId: String(job.id),
        matterId: id,
        matterEnd: true,
        resultVersion: String(job.updatedAt),
        stillRelevant: () => find()?.status === 'completed',
      })
      if (out.errors.length) this.observedJobPushState.delete(key)
    } catch {
      this.observedJobPushState.delete(key)
    }
  }

  private async inspectJobForPush(jobId: string): Promise<void> {
    let job: Record<string, unknown>
    try {
      job = this.ctx.jobLedger.readJob(jobId, true)
    } catch {
      return
    }
    const st = String(job.status ?? '')
    if (terminalJobStatus(st)) {
      this.ctx.mobileControl.untrackInFlightJob(jobId)
    }

    const bot = job.bot && typeof job.bot === 'object' ? (job.bot as Record<string, unknown>) : {}
    const conversationId = typeof bot.conversationId === 'string' ? bot.conversationId : undefined

    // If entering human_handoff, immediately broadcast mask event to all connected mobile viewers (FR-07.2 / E-11)
    if (st === 'waitingInput') {
      const gui =
        bot.guiApproval && typeof bot.guiApproval === 'object'
          ? (bot.guiApproval as Record<string, unknown>)
          : null
      if (
        gui &&
        (gui.kind === 'human_handoff' || gui.kind === 'browser_handoff' || gui.handoff === true) &&
        conversationId
      ) {
        void this.notifyHumanHandoffMask(conversationId, jobId, '桌面正在人工敏感操作中，画面已自动隐藏')
      }
    }

    let identity = {}
    if (conversationId && st === 'waitingInput') {
      try {
        const view = this.ctx.bots.conversation(conversationId)
        const card = view.structuredInputs.find(
          (c) => c.jobId === jobId && c.status === 'pending' && c.sessionKind === 'conversation',
        )
        identity = mobileCardIdentity(
          bot,
          card ? this.ctx.structuredInputs.get(String(card.id)) : undefined,
          this.ctx.bots.mobileQuestion(jobId),
        )
      } catch {
        /* only a read-only link is possible */
      }
    }
    const key = JSON.stringify([jobId, st, identity])
    if (this.observedJobPushState.has(key)) return
    this.observedJobPushState.set(key, st)
    if (this.observedJobPushState.size > 4096)
      this.observedJobPushState.delete(this.observedJobPushState.keys().next().value!)
    const category =
      st === 'waitingInput'
        ? 'waitingInput'
        : st === 'completed' || st === 'succeeded'
          ? 'finished'
          : st === 'interrupted' || st === 'failed' || st === 'canceled' || st === 'cancelled'
            ? 'interrupted'
            : null
    if (!category) return
    try {
      const pendingCount = this.ctx.allPendingJobs().total
      if (
        !conversationId ||
        bot.homeWorkspace ||
        bot.delegation ||
        (category === 'waitingInput' && !('requestId' in identity))
      )
        return
      const relevant = () => {
        const current = this.ctx.jobLedger.readJob(jobId, true)
        if (current.status !== st) return false
        if (category !== 'waitingInput') return true
        const view = this.ctx.bots.conversation(conversationId)
        const card = view.structuredInputs.find(
          (c) => c.jobId === jobId && c.status === 'pending' && c.sessionKind === 'conversation',
        )
        return (
          JSON.stringify(identity) ===
          JSON.stringify(
            mobileCardIdentity(
              current.bot as Record<string, unknown>,
              card ? this.ctx.structuredInputs.get(String(card.id)) : undefined,
              this.ctx.bots.mobileQuestion(jobId),
            ),
          )
        )
      }
      const result = await this.pushDispatcher.dispatchEvent({
        category,
        pendingCount,
        conversationId,
        jobId,
        matterId: typeof bot.matterId === 'string' ? bot.matterId : undefined,
        resultVersion: category === 'waitingInput' ? undefined : String(job.updatedAt ?? ''),
        status: st,
        stillRelevant: relevant,
        ...identity,
      })
      if (result.errors.length) this.observedJobPushState.delete(key)
    } catch {
      /* A failed notification must not stop the workbench. */
    }
  }

  private async inspectMandateForPush(mandateId: string): Promise<void> {
    try {
      const m = this.ctx.mandates.getMandate(mandateId) as Record<string, unknown>
      if (m.status !== 'suspended') return
      const key = `mandate:${mandateId}:${String(m.updatedAt ?? '')}`
      if (this.observedJobPushState.get(key)) return
      this.observedJobPushState.set(key, 'suspended')
      const pendingCount = this.ctx.allPendingJobs().total
      const result = await this.pushDispatcher.dispatchEvent({
        category: 'suspended',
        pendingCount,
        mandateId,
        cardVersion: String(m.version ?? ''),
        stillRelevant: () => {
          const live = this.ctx.mandates.getMandate(mandateId) as Record<string, unknown>
          return live.status === 'suspended' && live.version === m.version
        },
      })
      if (result.errors.length) this.observedJobPushState.delete(key)
    } catch {
      // ignore
    }
  }
}
