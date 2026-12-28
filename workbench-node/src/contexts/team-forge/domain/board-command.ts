import { z } from 'zod'
import { id } from './team-protocol.js'

const note = z.string().trim().min(1).max(3000)
const optional = z.string().trim().max(512)
const key = id.or(z.literal(''))
const list = z
  .array(id)
  .max(200)
  .refine((ids) => new Set(ids).size === ids.length)
const projects = z
  .array(z.string().min(1).max(512))
  .max(200)
  .refine((ids) => new Set(ids).size === ids.length)
const binding = { spec: key, version: key, primary: key, clauses: list }
const choice = z
  .array(note)
  .min(2)
  .max(12)
  .refine((values) => new Set(values).size === values.length)
const number = z.int().nonnegative()
const preparationRevision = z.string().regex(/^[a-f0-9]{64}$/).optional()
const stamp = z.iso.datetime()
const attempt = z.strictObject({
  job: id,
  conversation: id,
  actor: note,
  bot: id,
  status: z.enum(['queued', 'running', 'waitingInput', 'stopping', 'suspended', 'interrupted', 'recoveryRequired', 'stopped', 'completed', 'failed', 'canceled']),
  at: stamp,
  projects,
  permission: note,
  skills: z.array(note).max(100),
  repairClause: id.optional(),
  repairRounds: z.int().min(0).max(3).optional(),
  delegation: id.optional(),
  cleared: z.boolean().optional(),
})
const proof = z.strictObject({
  id,
  version: id,
  clauses: list,
  scenario: note,
  combination: note,
  at: note,
  observation: note,
  action: note,
  environment: note,
  limits: z.string().max(3000),
  kind: note,
  actor: note,
  job: id.optional(),
  result: z.enum(['passed', 'failed', 'unverified']),
})
const signoffs = z
  .array(z.strictObject({ branch: note, clauses: list }))
  .min(1)
  .max(200)
export const command = z.strictObject({
  key: id,
  task: key,
  revision: number,
  action: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('create'),
      ...binding,
      title: note,
      product: note,
      owner: id,
      projects,
      channel: key,
      initialBot: id.optional(),
      startSelf: z.boolean().optional(),
      preparationRevision,
      independent: z.boolean().optional(),
      dispatchTarget: z.strictObject({conversation:id,tag:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
      dispatchRequest: z.string().regex(/^[a-f0-9]{32}$/).optional(),
      completion: z.enum(['candidate', 'writeback']).optional(),
      parent: key,
      personal: z.boolean(),
      responsibility: note,
      needsAcceptance: z.boolean(),
      signoffs: signoffs.optional(),
    }),
    z.strictObject({ kind: z.literal('defineSignoffs'), signoffs }),
    z.strictObject({ kind: z.literal('finding'), version: id, run: id, clause: id, observation: note,
      category: z.enum(['observation', 'counterexample']) }),
    z.strictObject({
      kind: z.literal('bind'),
      ...binding,
      reason: note,
      descendants: z
        .array(z.strictObject({ id, revision: number }))
        .max(200)
        .optional(),
    }),
    z.strictObject({ kind: z.literal('move'), parent: key, targetRevision: number.optional(), descendants: z.array(id).optional() }),
    z.strictObject({ kind: z.literal('owner'), owner: id }),
    z.strictObject({ kind: z.literal('remind'), done: z.boolean(), previous: id.optional() }),
    z.strictObject({
      kind: z.literal('stage'),
      stage: z.enum(['待开始', '进行中', '等待中', '待确认', '已结束']),
      reason: note,
      result: z.enum(['成功', '取消', '未达成']).optional(),
    }),
    z.strictObject({ kind: z.literal('verifyExit'), job: id, reason: note }),
    z.strictObject({ kind: z.literal('resumeSelf'), preparationRevision }),
    z.strictObject({ kind: z.literal('attachBot'), channel: id, executor: id, conversation: id, tag: z.string().regex(/^[a-f0-9]{64}$/) }),
    z.strictObject({ kind: z.literal('assign'), executor: note, reason: note }),
    z.strictObject({ kind: z.literal('attempt'), attempt }),
    z.strictObject({
      kind: z.literal('ask'),
      id,
      to: id,
      question: note,
      options: choice,
      expires: stamp.optional(),
      job: id.optional(),
      input: id.optional(),
    }),
    z.strictObject({ kind: z.literal('redirect'), id, to: key }),
    z.strictObject({ kind: z.literal('answer'), id, decision: number, answer: note, reason: note.optional() }),
    z.strictObject({ kind: z.literal('receive'), id, decision: number }),
    z.strictObject({
      kind: z.literal('submit'),
      to: id,
      proof: id,
      branch: note,
      clauses: list.optional(),
      uncovered: note,
      supplement: z.string().trim().max(3000),
    }),
    z.strictObject({ kind: z.literal('evidence'), proof }),
    z.strictObject({ kind: z.literal('adopt'), finding: id, job: id, product: note }),
    z.strictObject({ kind: z.literal('correct'), finding: id, job: id, product: id.optional(), active: z.boolean(), reason: note }),
    z.strictObject({ kind: z.literal('share'), visible: z.boolean() }),
  ]),
})
