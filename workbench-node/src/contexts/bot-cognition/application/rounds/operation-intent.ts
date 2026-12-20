import type { OperationIntent } from '../../../../protocol/contracts/bot-operation-intent.js'

export { operationIntent, type OperationIntent } from '../../../../protocol/contracts/bot-operation-intent.js'

export function permittedFile(intent: OperationIntent, path: string) {
  return (
    !intent.readOnly &&
    !intent.denied.some((p) => p.toLowerCase() === path.toLowerCase()) &&
    (!intent.only || intent.only.includes(path))
  )
}
