import { WorkbenchError } from '../protocol.js'

/** Kept for old clients. History, stop, revocation and acceptance have separate handlers. */
export function retiredDelivery(): never {
  throw new WorkbenchError('GONE', '工程任务已停止新建和续跑，请回到 Bot 单聊或频道继续。', 410)
}
