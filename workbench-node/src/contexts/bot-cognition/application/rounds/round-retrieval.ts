import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { createScopedReadOnlyTools } from '../bot-readonly-tools.js'
import { redactToolFields } from '../../domain/trace-redaction.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'

export function roundRetrieval(
  ctx: RoundRuntimeContext, params: ExecuteRoundParams, readSkillsInTurn: Set<string>,
  conversationHistoryOnly: boolean | undefined,
  askQuestion: (input: { prompt: string, reason: string, options: string[] }, signal: AbortSignal) => Promise<string>,
) {
  const { jobId, convId, assistantId, controller, home } = params
  const map = home?.maps.length === 1 ? home.maps[0] : undefined
  const access = home?.access
  const service = ctx.home
  // An unassigned seat may read its pinned CLI bundle only. No history, wiki or project tools.
  const skills = [...params.enabledSkills, ...params.selectedSkills]
  const bundleOnly = params.channelMaterials && !params.matterId && skills.length > 0 &&
    skills.every(skill => !skill.projectId && skill.id.startsWith('bundle:'))
  const tools = (!params.channelMaterials || bundleOnly) && !params.matterExpert && ctx.botSearch
    ? createScopedReadOnlyTools({
        sessionKey: `${convId}:${jobId}`,
        restrictHistoryToConversation: conversationHistoryOnly,
        workbench: ctx.workbench,
        specGovernance: ctx.specGovernance,
        verifyOwnHomeId: map && access && service && !params.isChannel
          ? (projectId, root) => service.verifyOwnHomeId(map, access, projectId, root)
          : undefined,
        store: ctx.store,
        searchService: ctx.botSearch,
        desktopSearch: params.allowDesktopMemory,
        askMemoryCondition: async (input,signal) => {
          const answer=await askQuestion(input,signal)
          const job=ctx.jobLedger.findJob(jobId)
          if (!job || terminalJobStatus(String(recordedJob(job).status)) || signal.aborted ||
              controller.signal.aborted || ctx.isClosing() || ctx.contextSync?.isConversationInvalidated(convId)) return ''
          return answer
        },
        originalPrompt: params.rawPrompt,
        conversationId: convId, assistantId, matterId: params.matterId, ignoredMemoryIds: params.ignoredMemoryIds,
        scope: params.isChannel && params.channelId
          ? { kind: 'channel', channelId: params.channelId, projectId: params.boundProjectId }
          : { kind: 'solo', assistantId, projectId: params.boundProjectId },
        folderScope: params.folderScope,
        skillCheckoutRoot: params.checkoutRoot ?? undefined,
        enabledSkills: params.enabledSkills,
        selectedSkills: params.selectedSkills,
        readBundleSkill: ctx.bundleProfiles
          ? (profile, skill, reference) => ctx.bundleProfiles!.readBundleSkill(profile, skill, reference)
          : undefined,
        onMemoryRead: (type, item) => {
          // Track dynamically retrieved items even when prompt assembly skipped them.
          // Session comparisons use the same content-free digest as usedBaseline.
          const seen = type === 'project_fact' ? params.seenProjectFacts : params.seenMemories
          const index = seen.findIndex(old => old.id === item.id)
          if (index < 0) seen.push(item)
          else seen[index] = item
        },
        onSkillRead: (skillId) => {
          readSkillsInTurn.add(skillId)
          ctx.contextSync?.recordSkillRead(convId, skillId)
        },
        onTrace: (evt) => {
          ctx.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'botReadOnlyToolCall',
                payload: redactToolFields({ ...evt }),
                createdAt: new Date().toISOString(),
              },
            ],
          })
          ctx.onChanged?.()
        },
      })
    : null
  if (tools && (params.contextMode === 'temporary' || params.ignoredMemoryIds?.length))
    return { ...tools, onSearchMemoryAndHistory: undefined }
  return bundleOnly && tools
    ? { onReadSkill: tools.onReadSkill, onReadProjectWiki: undefined, onSearchMemoryAndHistory: undefined }
    : tools
}
