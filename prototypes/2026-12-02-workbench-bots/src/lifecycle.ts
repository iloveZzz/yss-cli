import { newBotConfig, newChannelConfig, type BotConfig, type ChannelConfig, type DeliveryItem, type ObjectKind } from './model'

export interface CreationReceipt {
  kind: ObjectKind
  id: string
}

export interface CreationState {
  view: ObjectKind | null
  bot: BotConfig
  channel: ChannelConfig
  fromChannel: boolean
  copyId: string
  receipt: CreationReceipt | null
  rehearsed: ObjectKind[]
}

export function newCreationState(): CreationState {
  return { view: null, bot: newBotConfig(), channel: newChannelConfig(), fromChannel: false, copyId: '', receipt: null, rehearsed: [] }
}

export interface AttentionItem {
  conversationId: string
  roundId?: string
  owner: string
  assistant: string
  prompt: string
  state: 'question' | 'receipt' | 'stop' | 'interrupted'
  localOnly?: boolean
}

export const attentionLabels: Record<AttentionItem['state'], string> = {
  question: '待你答复',
  receipt: '受理结果待核对',
  stop: '停止结果待核对',
  interrupted: '中断待处理',
}

export const sampleDelivery: DeliveryItem[] = [
  { title: '员工目录空状态', state: '已交付', evidence: '已确认写入 src/views/staff/StaffTree.vue' },
  { title: '搜索筛选反馈', state: '未完成', evidence: '本轮未改动筛选组件' },
  { title: '390px 窄屏验证', state: '尚未执行', evidence: '验证步骤未开始' },
  { title: '键盘回焦验收', state: '待核对', evidence: '目前没有可核对的执行记录' },
]
