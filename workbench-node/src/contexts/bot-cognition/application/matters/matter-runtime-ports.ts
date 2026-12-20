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
  dataDir: string
  directory: BotDirectoryRepository
  admin: LocalBotsAdmin
  workbench: Workbench
  delegation: () => BotDelegationService
  invalidated: (id: string) => boolean
  listDeliveries: () => ModelRow[]
}
