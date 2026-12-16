import { finishReview } from './handoff-decisions.js'
import { childOverrides } from '../admin/run-inheritance.js'
import { computeHandoffGuiControlConfig } from '../../../execution-sandbox/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { conversationGuiControlConfigSchema } from '../../../../protocol/contracts/gui-control.js'
import type { ModelRow } from '../../../../store.js'
import { assertNoMemorySecrets, assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'
import { parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import { validateReview } from './conversation-history.js'
import {
  handoffSectionsSchema,
  MAX_HANDOFF_SUMMARY_CHARS,
  renderHandoffMarkdown,
  type StoredHandoffDraft,
  type HandoffSixSections,
} from './handoff-runtime.js'

export function prepareChild(
  draft: StoredHandoffDraft,
  body: {
    sections?: Partial<HandoffSixSections>
    title?: string
    review?: unknown
  },
  sourceConv: ModelRow,
  ownerOptions: ModelRow | null,
  newConvId: string,
  now: string,
) {
  const merged = { ...draft.sections, ...(body.sections ?? {}) }
  const fields = ['目标', '决定', '文件状态', '已排除方案', '约束', '下一步']
  Object.keys(handoffSectionsSchema.shape).forEach((key, index) => {
    const value = merged[key as keyof HandoffSixSections]
    if (typeof value !== 'string' || [...value.trim()].length > 2500)
      throw new WorkbenchError('INVALID_INPUT', `请检查第 ${index + 1} 栏「${fields[index]}」，每栏最多 2500 字。`, 400)
    assertNoMemorySecrets('handoff:' + key, value)
    assertNoStructuredSecrets(
      'handoff:' + key,
      value,
      `第 ${index + 1} 栏「${fields[index]}」疑似包含凭据，请移除后重试。`,
    )
  })
  const mergedSections = handoffSectionsSchema.parse(merged)
  const reviewedAs = validateReview(mergedSections, body.review, !!draft.coverage?.phoneChoice)
  const { remarkLength, phoneRule } = finishReview(draft.coverage, mergedSections, body.review, draft.sections.confirmedDecisions)
  if (reviewedAs === 'verified' && draft.coverage?.sources.some((s) => s.conflict))
    throw new WorkbenchError('CONFLICT', '原审阅仍有冲突，请写明最终决定或明确排除受影响的工作。', 409)
  const rendered = renderHandoffMarkdown(mergedSections)
  if ([...rendered].length > MAX_HANDOFF_SUMMARY_CHARS) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      `交接摘要总字数超过 ${MAX_HANDOFF_SUMMARY_CHARS} 字上限，请精简后再确认。`,
      400,
    )
  }

  // High-precision structured secret scan Fail-Closed (allows normal architecture terms like "密码/凭据", blocks real keys/tokens).
  assertNoStructuredSecrets(
    `handoff:${draft.id}`,
    rendered,
    '交接摘要命中高置信度敏感凭据或私钥，按 Fail-Closed 红线已阻断确认，请移除敏感内容后重试。',
  )

  const newTitle =
    (typeof body.title === 'string' && body.title.trim()) || `${String(sourceConv.title ?? '会话')}（交接续办）`
  assertNoMemorySecrets('handoff-title', newTitle)
  const sourceGuiParsed = conversationGuiControlConfigSchema.safeParse(sourceConv.guiControl)
  const targetOwnerOpts = parseBotAssistantOptions(ownerOptions)
  const inheritedGuiControl = computeHandoffGuiControlConfig(
    sourceGuiParsed.success ? sourceGuiParsed.data : undefined,
    targetOwnerOpts.guiControl,
  )
  const newConv: ModelRow = {
    id: newConvId,
    ownerId: sourceConv.ownerId,
    title: newTitle.slice(0, 256),
    archived: false,
    createdAt: now,
    version: 0,
    runtime: sourceConv.runtime ?? null,
    checkout: sourceConv.checkout ?? null,
    permission: sourceConv.permission ?? null,
    sandboxMode: sourceConv.sandboxMode ?? 'off',
    guiControl: inheritedGuiControl,
    draft: {
      version: 0,
      text: '',
      assistantId: null,
      needsRecipient: false,
      reference: null,
      expectedDelivery: [],
    },
    grant: null,
    // Provenance metadata — does NOT lock source S1 from deletion; degrades to safe tombstone if S1 is deleted!
    handoffSource: {
      handoffId: draft.id,
      browserScopeNarrowed:
        sourceGuiParsed.success &&
        sourceGuiParsed.data.browserProfileMode === 'attach_chrome' &&
        inheritedGuiControl.browserProfileMode !== 'attach_chrome',
      conversationId: draft.sourceConversationId,
      sourceTitle: draft.sourceTitle,
      sourceRoundCount: draft.sourceRoundCount,
      confirmedAt: now,
    },
    handoffSummary: rendered,
    handoffSections: mergedSections,
    ...(remarkLength ? { handoffRemarkLength: remarkLength } : {}),
    ...(phoneRule ? { handoffPhoneRule: phoneRule } : {}),
  }

  newConv.runOverrides = childOverrides(sourceConv, newConv, targetOwnerOpts)
  return { newConv, reviewedAs, mergedSections, rendered } as const
}
