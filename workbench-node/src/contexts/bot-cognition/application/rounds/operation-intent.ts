import type { OperationIntent } from '../../../../protocol/contracts/bot-operation-intent.js'

export { operationIntent, type OperationIntent } from '../../../../protocol/contracts/bot-operation-intent.js'

export function permittedFile(intent: OperationIntent, path: string) {
  return (
    !intent.readOnly &&
    !intent.denied.some((p) => p.toLowerCase() === path.toLowerCase()) &&
    (!intent.only || intent.only.includes(path))
  )
}

// Keep board data in the job and prompt, never in parsed instructions.
export function dispatchInstructions(prompt: string, board: boolean) {
  return board ? prompt.split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n') : prompt
}

// Repairs may change application sources, not the tests, instructions or
// configuration used to evaluate them. Enforce this on both file bridges.
export function boardImplementationPath(path: string) {
  const protectedPart = /(?:^|[._-])(?:__)?(?:tests?|specs?|fixtures?|mocks?|stubs?|coverage|e2e|cypress|playwright|vitest|jest|snapshots?|migrations?|scripts?|config(?:uration)?|secrets?|credentials?|deploy|docs|node_modules|dist|build|target)(?:__)?(?:[._-]|$)/i
  const parts = path.split('/')
  if (parts.some(part => !part || part.startsWith('.') || protectedPart.test(part))) return false
  const name = parts.at(-1)!
  if (/(?:Tests?|TestCase|Spec|IT|Config|Configuration)\.[^.]+$/.test(name)) return false
  return /\.(?:[cm]?[jt]sx?|vue|svelte|html?|s?css|sass|less|styl|java|kt|scala|py|rb|rs|go|cs|php|swift|dart|[ch](?:pp)?|m|mm|wxss|wxml|uvue|uts)$/i.test(name) ||
    /(?:^|[._/-])(?:schemas?|forms?)(?:[._/-]|$)/i.test(path) && /\.json$/i.test(name) ||
    /Mapper\.xml$/.test(name)
}
