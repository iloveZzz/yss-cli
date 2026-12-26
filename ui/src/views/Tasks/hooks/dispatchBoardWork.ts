import { boardPrompt, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import { botConversationCommand, checkBotReceipt, getBotConversation, sendBotTurn } from '@/services/workbench-bots'

// The board owns the request ID. Never generate a fresh ID on a lost reply.
export async function dispatchBoardWork(board: BoardSnapshot, task: Work, team: string, current: () => boolean) {
  const channel = board.channels.find(c => c.id === task.channel)
  const member = channel?.members.find(m => m.id === task.executor)
  const requestId = task.dispatchRequest
  const id = channel?.conversation
  if (!requestId || !id || task.creator !== board.actor || task.remoteOrigin || task.hidden ||
      id !== task.dispatchTarget?.conversation) throw new Error('请在原频道核对派发记录。')
  const receipt = await checkBotReceipt(id, requestId)
  if (receipt.state === 'accepted') return
  if (receipt.state === 'notAccepted') throw new Error('原请求已撤回，请重新核对交办安排。')
  if (!receipt.unreserved) throw new Error('频道仍在核实，暂不重复发送。')
  if (!member?.available || !member.deliveryTag || !task.canDispatch || !current() ||
      member.deliveryTag !== task.dispatchTarget.tag || task.stage !== '待开始' || task.attempts.length)
    throw new Error('权限或执行范围有变化，请核对后重新安排。')
  const prompt = boardPrompt(team, task)
  const assistantId = task.executor
  const recipientIds = [assistantId]
  let { conversation } = await getBotConversation(id)
  const draft = conversation.draft
  if (draft.text && (draft.text !== prompt || draft.assistantId !== assistantId || !draft.previewOnly) ||
      draft.reference || draft.images?.length || draft.composerReferences?.length || draft.prepared ||
      draft.intakeId || draft.continuation || draft.replyMatterId || draft.expectedDelivery?.length)
    throw new Error('频道中已有其他草稿，请先处理原草稿，再继续本次请求。')
  if (!current()) throw new Error('原任务已变化，请重新核对。')
  if (!draft.text) {
    const saved = await botConversationCommand({
      action:'saveDraft', id, version:draft.version, text:prompt, assistantId, selectRecipient:true,
      recipientIds, previewOnly:true, reference:null, composerReferences:[], images:[],
    })
    conversation = saved.conversation
  }
  if (!current() || conversation.draft.text !== prompt || !conversation.draft.previewOnly ||
      conversation.draft.assistantId !== assistantId || conversation.draft.recipientIds?.length !== 1 ||
      conversation.draft.recipientIds[0] !== assistantId)
    throw new Error('频道草稿已变化，请核对原请求。')
  try {
    await sendBotTurn(id, {
      requestId, prompt, assistantId, recipientIds, version:conversation.version,
      draftVersion:conversation.draft.version, grantId:null, turnPolicy:{action:'preview'},
      expectedChannelProject:member.project, deliveryTags:{[assistantId]:member.deliveryTag},
    })
  } catch (error) {
    const result = await checkBotReceipt(id, requestId).catch(() => undefined)
    if (result?.state === 'accepted') return
    if (result?.state === 'notAccepted' || result?.unreserved) throw error
    throw new Error('回执待核实，请在原任务核对，不要另建任务。')
  }
}
