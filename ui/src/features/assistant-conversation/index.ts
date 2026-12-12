// Public API of assistant-conversation feature (narrow interface; async sub-chunks stay lazy)
export { default as ConversationMessage } from './ui/ConversationMessage.vue'
export { default as ConversationReasoning } from './ui/ConversationReasoning.vue'
export { default as ConversationTool, type ToolScreenshotItem } from './ui/ConversationTool.vue'
export { default as ConversationProcessGroup } from './ui/ConversationProcessGroup.vue'
export { default as GrokProgress } from './ui/GrokProgress.vue'
export { default as ActivityDetail } from './ui/ActivityDetail.vue'

// Explicit async chunk loaders preserve Vite code-splitting behind the feature Public API
export const loadBotCanvasPane = () => import('./ui/BotCanvasPane.vue')
export const loadBotDiagramViewerPane = () => import('./ui/BotDiagramViewerPane.vue')

export * from './model/assistant-visual-host'
export * from './model/assistant-ui-markdown'
export * from './model/conversation'
export * from './model/job'
export { computeCanvasLineDiff as computeLineDiff } from './model/canvas-diff'
export * from './model/process-group'
export * from './model/usePacedText'
export * from './model/useSmoothAutoScroll'
