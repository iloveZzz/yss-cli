import { WorkbenchError } from '../../../protocol.js'

export const TRIAGE_BINDING_STATUSES = [
  'active',
  'unbound',
  'auth_revoked',
] as const

export type TriageBindingStatus = (typeof TRIAGE_BINDING_STATUSES)[number]

export const TRIAGE_BINDING_TRANSITIONS: Readonly<Record<TriageBindingStatus, readonly TriageBindingStatus[]>> = {
  active: ['unbound', 'auth_revoked'],
  auth_revoked: ['active', 'unbound'],
  unbound: ['active'],
}

export function canTransitionTriageBindingStatus(from: TriageBindingStatus, to: TriageBindingStatus): boolean {
  if (from === to) return true
  return TRIAGE_BINDING_TRANSITIONS[from].includes(to)
}

export function assertTriageBindingTransition(from: TriageBindingStatus, to: TriageBindingStatus): void {
  if (canTransitionTriageBindingStatus(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `MR 分诊绑定不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}

export const TRIAGE_MR_STATUSES = [
  'open',
  'merged',
  'closed',
  'unknown',
] as const

export type TriageMrStatus = (typeof TRIAGE_MR_STATUSES)[number]

export const TRIAGE_MR_TRANSITIONS: Readonly<Record<TriageMrStatus, readonly TriageMrStatus[]>> = {
  unknown: ['open', 'merged', 'closed'],
  open: ['merged', 'closed', 'unknown'],
  closed: ['open', 'merged'],
  merged: [],
}

export function canTransitionTriageMrStatus(from: TriageMrStatus, to: TriageMrStatus): boolean {
  if (from === to) return true
  return TRIAGE_MR_TRANSITIONS[from].includes(to)
}

export function assertTriageMrStatusTransition(from: TriageMrStatus, to: TriageMrStatus): void {
  if (canTransitionTriageMrStatus(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `MR 远端状态不允许从 "${from}" 逆转至 "${to}"。`,
    409,
    { from, to },
  )
}

export const TRIAGE_LIFECYCLE_STATUSES = [
  'active',
  'stale',
  'superseded',
  'ignored',
] as const

export type TriageLifecycle = (typeof TRIAGE_LIFECYCLE_STATUSES)[number]

export const TRIAGE_LIFECYCLE_TRANSITIONS: Readonly<Record<TriageLifecycle, readonly TriageLifecycle[]>> = {
  active: ['stale', 'superseded', 'ignored'],
  ignored: ['active', 'stale', 'superseded'],
  stale: ['superseded'],
  superseded: [],
}

export function canTransitionTriageLifecycle(from: TriageLifecycle, to: TriageLifecycle): boolean {
  if (from === to) return true
  return TRIAGE_LIFECYCLE_TRANSITIONS[from].includes(to)
}

export function assertTriageLifecycleTransition(from: TriageLifecycle, to: TriageLifecycle): void {
  if (canTransitionTriageLifecycle(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `MR 分诊项生命周期不允许从 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}
