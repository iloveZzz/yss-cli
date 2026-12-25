// Shared by the board and the two-account restart experiment. No transport or UI dependencies.
export type Actor = 'engineer' | 'product' | 'tester'
export const answers = ['先测失去读权', '先测失去登记资格'] as const
export type Answer = (typeof answers)[number]
export type Change = 'none' | 'unrelated' | 'affected' | 'missing'
export interface Receipt {
  id: string
  by: Actor
  value: Answer
  revision: number
}
export function newRequest() {
  return {
    key: 'SCRM/40/36/32/question/1',
    revision: 1,
    assignee: 'product' as Actor,
    open: true,
    permitted: true,
    change: 'none' as Change,
    receipt: null as Receipt | null,
    acknowledged: false,
  }
}
export type RequestState = ReturnType<typeof newRequest>
export function answerRequest(state: RequestState, actor: Actor, revision: number, value: Answer) {
  if (!state.permitted || actor !== state.assignee) throw Error('无答复权限')
  if (!state.open || state.revision !== revision) throw Error('请求已失效')
  if (!answers.includes(value)) throw Error('请先选择答复')
  if (state.receipt) {
    if (state.receipt.value !== value || state.receipt.by !== actor) throw Error('已有有效答复')
    return state.receipt
  }
  return (state.receipt = { id: state.key + '/' + revision, revision, by: actor, value })
}
export function delivery(state: RequestState, applied: string | null) {
  const receipt = state.receipt
  if (!state.open) return 'cancelled'
  if (!state.permitted) return 'restricted'
  if (!receipt) return 'pending'
  if (
    receipt.revision !== state.revision ||
    state.assignee !== receipt.by ||
    receipt.id !== state.key + '/' + state.revision
  )
    return 'stale'
  if (applied === receipt.id || state.acknowledged) return 'replay'
  if (applied || state.change === 'affected' || state.change === 'missing') return 'review'
  return 'resume'
}
