import type { z } from 'zod'
import { WorkbenchError } from '../../../protocol.js'
import {
  evaluateToolPolicy,
  type ToolPolicyDecision,
  type ToolPolicyRequest,
  type ToolPolicyRule,
  type ToolRiskTier,
} from '../domain/tool-policy-engine.js'

export interface ToolExecutionContext {
  readonly readOnlySession?: boolean
  readonly requestApproval?: (decision: ToolPolicyDecision) => Promise<'approved' | 'denied'>
  readonly onDecision?: (request: ToolPolicyRequest, decision: ToolPolicyDecision) => void
}

export interface ToolDescriptor<TInput = unknown, TOutput = unknown> {
  readonly name: string
  readonly namespace: string
  readonly description: string
  readonly riskTier: ToolRiskTier
  readonly inputSchema: z.ZodType<TInput>
  readonly extractTargetPaths?: (input: TInput) => readonly string[]
  readonly execute: (input: TInput, ctx: ToolExecutionContext) => Promise<TOutput> | TOutput
}

/**
 * Unified Tool Registry & Policy-Gated Execution Pipeline (`contexts/capability-tools`, FR-05).
 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDescriptor<any, any>>()
  private readonly customRules: ToolPolicyRule[] = []

  register<TInput, TOutput>(descriptor: ToolDescriptor<TInput, TOutput>): void {
    this.tools.set(descriptor.name, descriptor)
  }

  registerPolicyRule(rule: ToolPolicyRule): void {
    this.customRules.push(rule)
  }

  get(name: string): ToolDescriptor | undefined {
    return this.tools.get(name)
  }

  list(namespace?: string): readonly ToolDescriptor[] {
    const all = [...this.tools.values()]
    return namespace ? all.filter(t => t.namespace === namespace) : all
  }

  evaluate(name: string, rawArgs: unknown, ctx: ToolExecutionContext = {}): {
    readonly descriptor: ToolDescriptor
    readonly parsedArgs: unknown
    readonly decision: ToolPolicyDecision
  } {
    const descriptor = this.tools.get(name)
    if (!descriptor) {
      throw new WorkbenchError('NOT_FOUND', `未注册的受控工具：${name}`, 404)
    }
    const parsed = descriptor.inputSchema.safeParse(rawArgs)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', `工具「${name}」参数校验失败：${parsed.error.message}`, 400)
    }
    const req: ToolPolicyRequest = {
      toolName: descriptor.name,
      namespace: descriptor.namespace,
      riskTier: descriptor.riskTier,
      args: (parsed.data && typeof parsed.data === 'object' ? parsed.data : {}) as Record<string, unknown>,
      targetPaths: descriptor.extractTargetPaths?.(parsed.data),
      readOnlySession: ctx.readOnlySession,
    }
    const decision = evaluateToolPolicy(req, this.customRules)
    ctx.onDecision?.(req, decision)
    return { descriptor, parsedArgs: parsed.data, decision }
  }

  async invoke<TOutput = unknown>(name: string, rawArgs: unknown, ctx: ToolExecutionContext = {}): Promise<{
    readonly decision: ToolPolicyDecision
    readonly output?: TOutput
  }> {
    const { descriptor, parsedArgs, decision } = this.evaluate(name, rawArgs, ctx)
    if (decision.effect === 'deny') {
      throw new WorkbenchError('FORBIDDEN', decision.reason, 403)
    }
    if (decision.effect === 'ask_user') {
      if (!ctx.requestApproval) {
        return { decision }
      }
      const approval = await ctx.requestApproval(decision)
      if (approval !== 'approved') {
        throw new WorkbenchError('FORBIDDEN', `工具「${name}」未获人工确认授权。`, 403)
      }
    }
    const output = await descriptor.execute(parsedArgs, ctx) as TOutput
    return { decision, output }
  }
}
