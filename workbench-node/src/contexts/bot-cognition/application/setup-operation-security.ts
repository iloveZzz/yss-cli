import { isSuppressedExternalCuaSkill } from '../../execution-sandbox/index.js'
import { WorkbenchError } from '../../../protocol.js'
import { assertNoMemorySecrets } from '../infrastructure/bot-memory-facts.js'
import type { SetupOperation } from '../domain/setup-schema.js'

export function scanOperationSecrets(op: SetupOperation, idx: number): void {
  const fields: Array<[string, string | undefined]> = []
  if (op.kind === 'create_assistant' || op.kind === 'update_assistant') {
    fields.push(['name', op.name], ['title', op.title], ['instruction', op.instruction])
    if (op.kind === 'create_assistant') {
      op.suggestedPrompts?.forEach((p, i) => fields.push([`suggestedPrompts[${i}]`, p]))
      op.suggestedCases?.forEach((c, i) => fields.push([`suggestedCases[${i}].title`, c.title], [`suggestedCases[${i}].prompt`, c.prompt], [`suggestedCases[${i}].expectedOutcome`, c.expectedOutcome]))
    }
  } else if (op.kind === 'create_channel' || op.kind === 'update_channel') {
    fields.push(['name', op.name], ['title', op.title], ['purpose', op.purpose], ['expectedDelivery', op.expectedDelivery], ['instruction', op.instruction])
    if (op.kind === 'create_channel') {
      op.suggestedPrompts?.forEach((p, i) => fields.push([`suggestedPrompts[${i}]`, p]))
      op.suggestedCases?.forEach((c, i) => fields.push([`suggestedCases[${i}].title`, c.title], [`suggestedCases[${i}].prompt`, c.prompt], [`suggestedCases[${i}].expectedOutcome`, c.expectedOutcome]))
    }
    if (op.memberDuties) {
      for (const [k, v] of Object.entries(op.memberDuties)) fields.push([`memberDuties.${k}`, v])
    }
  } else if (op.kind === 'create_folder') {
    fields.push(['name', op.name])
  }
  for (const [fieldName, value] of fields) {
    if (!value) continue
    try {
      assertNoMemorySecrets(`setup-proposal-op-${idx + 1}-${fieldName}`, value)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '检测到敏感凭据'
      throw new WorkbenchError('FORBIDDEN', `子操作 #${idx + 1}（${fieldName}）触发敏感凭据拦截：${msg}`, 403)
    }
  }
}

const FORBIDDEN_OP_KINDS = new Set([
  'archive',
  'archive_assistant',
  'archive_channel',
  'delete',
  'delete_assistant',
  'delete_channel',
  'delete_folder',
  'delete_conversation',
  'clear_memory',
  'clear_facts',
  'install_skill',
  'issue_mandate',
  'grant_edit',
])

export function checkSetupOperations(rawInput: unknown) {
  // Check explicitly for forbidden operation kinds before Zod parse to give crystal-clear model feedback
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const rawOps = (rawInput as Record<string, unknown>).operations
    if (Array.isArray(rawOps)) {
      for (let i = 0; i < rawOps.length; i += 1) {
        const op = rawOps[i]
        const kind = op && typeof op === 'object' ? String((op as Record<string, unknown>).kind ?? '') : ''
        if (FORBIDDEN_OP_KINDS.has(kind)) {
          throw new WorkbenchError(
            'FORBIDDEN',
            `子操作 #${i + 1} 请求了禁止操作「${kind}」：对话配置提案严禁归档、永久删除、清空记忆、安装外部技能、签发 Mandate 或授予本轮编辑权。`,
            403,
          )
        }
        if (op && typeof op === 'object') {
          const rec = op as Record<string, unknown>
          if (
            ['prototypePreview', 'allowProjectPrototypePreview', 'memberPrototypeProjects', 'guiControl', 'gui_control', 'guiLevel', 'allowedOrigins', 'blockedSites', 'blocked_sites', 'allowedNativeApps', 'allowAttachChrome', 'allow_attach_chrome', 'browserProfileMode', 'browser_profile_mode', 'browserProfileName', 'browser_profile_name'].some(k => k in rec)
          ) {
            throw new WorkbenchError(
              'FORBIDDEN',
              `子操作 #${i + 1} 试图通过对话式配置提案设置或放宽 GUI 桌面与浏览器控制权限。按安全红线，对话新建助手由系统预设 G2 内置隔离浏览器，修改提案严禁设置或放宽 GUI 权限及网站访问策略，请在本机工作台助手设置中手工配置。`,
              403,
            )
          }
          const enableSkills = Array.isArray(rec.enableSkills) ? rec.enableSkills : []
          if (enableSkills.some(s => typeof s === 'string' && isSuppressedExternalCuaSkill(s.split('/').pop() ?? s))) {
            throw new WorkbenchError(
              'FORBIDDEN',
              `子操作 #${i + 1} 试图启用原版 cua-driver 外部技能：该技能已由工作台内置受控桌面控制纪律接管，禁止通过提案启用。`,
              403,
            )
          }
        }
      }
    }
  }
}
