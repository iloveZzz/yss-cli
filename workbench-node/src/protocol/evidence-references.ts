import { z } from 'zod'
import type { SpecEvidence } from './spec-reader.js'

const name = z.string().trim().min(1).max(256)
export const recordFields = {
  title: name.optional(),
  target: name.optional(),
  recordId: name.optional(),
  references: z.array(z.object({ recordId: name, projectId: name.optional(), version: name })).max(100).optional(),
}
// A record addressed to the whole version needs no invented clause or test scenario.
export function versionRecord(stages: string[], kind?: string) {
  return stages.some(stage => ['handoff', 'implementation', 'delivery'].includes(stage)) ||
    /^(提交|改动|发送凭据|接收回执|发布记录|部署|交付回执)$/.test(kind ?? '')
}

type Citation = { recordId: string; projectId?: string; version: string }

// One instance per authorized reader. Source-local identifiers and unresolved
// references never appear in the serialized view, including aggregate counts.
export class EvidenceReferences {
  private readonly index = new Map<string, SpecEvidence | null>()
  private readonly pending = new Map<SpecEvidence, string[]>()

  add(fact: SpecEvidence, project: string, recordId?: string, refs?: Citation[]) {
    if (recordId && fact.version) {
      const key = JSON.stringify([project, recordId, fact.version])
      const prior = this.index.get(key)
      this.index.set(key, prior === undefined || prior?.id === fact.id ? fact : null)
    }
    if (refs?.length) this.pending.set(fact, refs.map(ref =>
      JSON.stringify([ref.projectId ?? project, ref.recordId, ref.version])))
  }

  resolve() {
    for (const [fact, keys] of this.pending) {
      const ids = new Set<string>()
      for (const key of keys) {
        const target = this.index.get(key)
        if (!target || target.id === fact.id) continue
        if (target.clauses.length && fact.clauses.length &&
            !target.clauses.some(id => fact.clauses.includes(id))) continue
        ids.add(target.id)
      }
      if (ids.size) fact.related = [...ids]
      else delete fact.related
    }
  }
}
