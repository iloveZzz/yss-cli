import { z } from 'zod'

type Brand<K extends string, T> = T & { readonly __brand: K }

export type SpecId = Brand<'SpecId', string>
export type ProjectId = Brand<'ProjectId', string>

const nonEmptyIdSchema = z.string().trim().min(1)

export function asSpecId(raw: string): SpecId {
  return nonEmptyIdSchema.parse(raw) as SpecId
}

export function asProjectId(raw: string): ProjectId {
  return nonEmptyIdSchema.parse(raw) as ProjectId
}

export function parseSpecIdOrNull(raw: unknown): SpecId | null {
  const parsed = nonEmptyIdSchema.safeParse(raw)
  return parsed.success ? (parsed.data as SpecId) : null
}
