const prefix = 'yss-local-draft-'
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}'
const specDraftIdPattern = new RegExp('^' + prefix + '([a-f0-9]{32})-' + uuid + '$')
const legacyDraftIdPattern = new RegExp('^' + prefix + uuid + '$')

export const draftBlockReason = 'YSS 本地草稿。发送范围尚待验证。'

export function isLocalDraftId(id: string | undefined): boolean {
  return id !== undefined && (specDraftIdPattern.test(id) || legacyDraftIdPattern.test(id))
}

export function specForDraft(id: string): string | undefined {
  return specDraftIdPattern.exec(id)?.[1]
}

export function newLocalDraftId(specId: string): string {
  return prefix + specId + '-' + globalThis.crypto.randomUUID()
}
