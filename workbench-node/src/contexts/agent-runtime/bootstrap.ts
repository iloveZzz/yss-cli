import type { DomainEventBus } from '../../runtime/event-bus.js'
import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import { AgentRuntimeRegistry, setDefaultAgentRuntimeRegistry, type AgentRuntimeRegistryOptions } from './registry.js'
import { PiRuntimeManager } from './pi/pi-manager.js'

export interface AgentRuntimeContextDeps {
  readonly dataDir: string
  readonly capabilities: CapabilityPolicy
  readonly bus: DomainEventBus
  readonly options?: AgentRuntimeRegistryOptions
  readonly piOccupancy: () => { blockers: string[], diagnostics: string[] }
}

export function createAgentRuntimeContext(deps: AgentRuntimeContextDeps) {
  const agentRuntimes = new AgentRuntimeRegistry(deps.capabilities, deps.options)
  setDefaultAgentRuntimeRegistry(agentRuntimes)
  const piManager = new PiRuntimeManager({
    dataDir: deps.dataDir,
    hasBlockingPiBotJobs: () => {
      const { blockers, diagnostics } = deps.piOccupancy()
      for (const diagnostic of diagnostics) console.warn(diagnostic)
      const count = blockers.length
      return {
        blocked: count > 0,
        count,
        reason: count > 0
          ? `Pi 维护已暂停，请核实 ${count} 项作业后重新发起。${blockers.join('、')}`
          : null,
      }
    },
    onJobChanged: (job) => {
      deps.bus.emit('job', { jobId: job.id, aggregateId: job.id })
    },
  })
  return { agentRuntimes, piManager }
}
