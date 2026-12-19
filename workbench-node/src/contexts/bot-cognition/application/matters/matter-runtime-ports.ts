import type { MatterHomePorts } from './matter-home.js'
import type { MatterOriginPorts } from './matter-delivery-origin.js'
import { type Workbench } from '../../../spec-governance/index.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { type LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { BotDelegationService } from '../delegation/bot-delegation-service.js'
import type { ModelRow } from '../../../../store.js'

export interface MatterRuntimePorts extends MatterOriginPorts, MatterHomePorts {
  guiControl?: import('../../../execution-sandbox/index.js').GuiControlService
  ensureSkillCatalog?: () => Promise<unknown>
  assistantBusy?: (id: string) => boolean
  verifiers: import('../../../execution-sandbox/index.js').ScopedVerifierService
  dataDir: string
  directory: BotDirectoryRepository
  admin: LocalBotsAdmin
  workbench: Workbench
  rounds: () => {
    start: (conversationId: string, body: unknown,
      internal: { matterId: string; matterContinuation: { manual: boolean; evidenceVersion?: number; scheduled?: boolean; requestId: string; expertId?: string } }) => Promise<ModelRow>
    cancelJob: (id: string) => ModelRow
    isJobActive: (id: string) => boolean
  }
  delegation: () => BotDelegationService
  invalidated: (id: string) => boolean
  isStalled: () => boolean
  recoveryStatus: (id: string) => 'completed' | 'failed' | 'canceled' | 'interrupted' | undefined
  findDelivery: (id: string) => ModelRow | null
  listDeliveries: () => ModelRow[]
  onChanged: () => void
}

export interface IsolationRuntime extends Pick<import('./matter-audience.js').MatterAudience,'context' | 'assertRecipient'> {
  service: Pick<import('./matter-service.js').ChannelMatterService,
    'require' | 'recordCombination' | 'recordBaseline' | 'beginVerification' | 'finishVerification' | 'suspendIsolation' | 'reconcile'>
  automation: Pick<import('./matter-automation.js').MatterAutomation,'evaluate' | 'inspect' | 'revoke'>
  verifyHome(item: import('../../../../protocol/contracts/bot-matter.js').ChannelMatter): Promise<void>
  mayShareFiles(id: string, projectId: string, paths: string[]): boolean
}
