import type { DomainEventBus } from '../../runtime/event-bus.js'
import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import { AgentRuntimeRegistry, setDefaultAgentRuntimeRegistry, type AgentRuntimeRegistryOptions } from './registry.js'
function isPiAgentHost(value: unknown): boolean {
  return value === 'pi'
}
import { PiRuntimeManager } from './pi/pi-manager.js'

export interface AgentRuntimeContextDeps {
  readonly dataDir: string
  readonly capabilities: CapabilityPolicy
  readonly bus: DomainEventBus
  readonly options?: AgentRuntimeRegistryOptions
  readonly countBlockingPiJobs: () => number
}

export function createAgentRuntimeContext(deps: AgentRuntimeContextDeps) {
  const agentRuntimes = new AgentRuntimeRegistry(deps.capabilities, deps.options)
  setDefaultAgentRuntimeRegistry(agentRuntimes)
  const piManager = new PiRuntimeManager({
    dataDir: deps.dataDir,
    hasBlockingPiBotJobs: () => {
      const count = deps.countBlockingPiJobs()
      return {
        blocked: count > 0,
        count,
        reason: count > 0
          ? `当前存在 ${count} 项运行中、待答复、排队中或待核对的 Pi 相关作业，请待作业结束后再执行此操作。`
          : null,
      }
    },
    onJobChanged: (job) => {
      deps.bus.emit('job', { jobId: job.id, aggregateId: job.id })
    },
  })
  return { agentRuntimes, piManager, isPiAgentHost }
}
