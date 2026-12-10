import type { ElementNode } from '@openuidev/lang-core'
import type { z } from 'zod'
import type { OpenUiProsePolicy, OpenUiSceneId } from '../../protocol/openui/core.js'

/**
 * Declarative scene contract for the universal controlled OpenUI orchestration kernel (Phase 2).
 */
export interface OpenUiSceneComponentSpec {
  readonly name: string
  readonly description: string
  readonly props: z.ZodTypeAny
}

export interface OpenUiValidatedResult<TPlan> {
  readonly ok: true
  readonly plan: TPlan
}

export interface OpenUiValidationFailure {
  readonly ok: false
  readonly errors: string[]
}

export type OpenUiValidationOutcome<TPlan> = OpenUiValidatedResult<TPlan> | OpenUiValidationFailure

export interface OpenUiSceneDefinition<TFacts, TPlan extends { openui?: string }> {
  readonly sceneId: OpenUiSceneId
  readonly rootComponent: string
  readonly prosePolicy: OpenUiProsePolicy
  readonly components: readonly OpenUiSceneComponentSpec[]
  readonly sizeLimit?: number
  readonly timeoutMs?: number

  buildPrompt(question: string, facts: TFacts, previous?: TPlan): string

  validateRoot(
    root: ElementNode,
    facts: TFacts,
    question: string,
    previous: TPlan | undefined,
    partial: boolean,
  ): OpenUiValidationOutcome<TPlan>
}
