import type { InjectionKey } from 'vue'
import type { BotCanvasSnapshot } from '@/services/workbench-bots'

export interface DiagramInspectTarget {
  kind: 'chart' | 'mermaid'
  code: string
  title: string
  triggerEl?: HTMLElement | null
}

export interface CanvasOpenRequest {
  snapshotId?: string
  logicalId: string
  version?: number | null
  liveSnapshot?: BotCanvasSnapshot
  triggerEl?: HTMLElement | null
}

export interface AssistantVisualHost {
  openDiagram: (target: DiagramInspectTarget) => void
  openCanvas: (request: CanvasOpenRequest) => void
}

export interface AssistantCanvasContext {
  readonly enabled: boolean
  readonly streaming: boolean
  readonly roundId?: string
  readonly assistantName?: string
  readonly roundCanvases: readonly BotCanvasSnapshot[]
  readonly latestVersionByLogical: Readonly<Record<string, number>>
}

export interface AssistantMediaContext {
  readonly conversationId?: string
  readonly roundId?: string
  readonly readOnlyDsh?: boolean
}

export const assistantVisualHostKey: InjectionKey<AssistantVisualHost> = Symbol('assistant-visual-host')
export const assistantCanvasContextKey: InjectionKey<AssistantCanvasContext> = Symbol('assistant-canvas-context')
export const assistantMediaContextKey: InjectionKey<AssistantMediaContext> = Symbol('assistant-media-context')
