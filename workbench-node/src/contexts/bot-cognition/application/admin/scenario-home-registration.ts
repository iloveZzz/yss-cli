import type { ModelRow } from '../../../../store.js'
import type { StoredBotSetupProposal } from '../../domain/setup-schema.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { asArray, asObject } from '../local-bot-prompt.js'

// Only a completed preparation belonging to this proposal can opt a new
// channel in. Save it in the channel transaction, outside editable settings.
export function scenarioHomeRegistration(repo: BotDirectoryRepository, proposal: StoredBotSetupProposal,
  main: string | null | undefined, members: string[], assistants: ModelRow[]) {
  const preparationId = proposal.scenarioRequest?.preparationId
  if (!main || !preparationId || proposal.scenarioRequest?.channelTemplateId !== 'channel-rnd-delivery') return {}
  const task = repo.find('botProjectPreparation', preparationId)
  const input = asObject(task?.input)
  const entries = asArray(task?.entries)
  if (task?.status !== 'completed' || !task.homeId || proposal.conversationId !== input.setupSessionId ||
      input.scenarioId !== 'channel-rnd-delivery' || input.layout !== 'product' || entries[0]?.projectId !== main) return {}
  return { scenarioHome: {
    preparationId, homeId: task.homeId,
    projects: entries.map(({ projectId, entryId, role }) => ({ projectId, entryId, role })),
    profiles: Object.fromEntries(members.map(id => [id, asObject(assistants.find(a => a.id === id)?.settings).profile])),
  } }
}
