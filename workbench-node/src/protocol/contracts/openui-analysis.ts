import { z } from 'zod'
import { wireObject } from '../wire.js'

/**
 * Shared HTTP contracts for OpenUI global model settings, Spec Progress actions,
 * Phase 3a Spec Portfolio analysis, and Phase 3b Bot Trace diagnosis.
 * Strictly obeys R11 (`WIRE_SCHEMA_POLICY`): uses `wireObject` (append-only wire schemas).
 */

export const openUiModelSelectionSchema = wireObject({
  host: z.string().trim().min(1).max(32).optional(),
  provider: z.string().trim().min(1).max(80),
  id: z.string().trim().min(1).max(160),
})

export const updateOpenUiModelSettingsRequestSchema = wireObject({
  model: openUiModelSelectionSchema.nullable(),
})

export const pilotSubmitRequestSchema = wireObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  basisKey: z.string().regex(/^[0-9a-f]{64}$/),
  question: z.string().trim().min(1).max(600),
  mode: z.enum(['vue', 'openui']),
  previous: z.string().regex(/^[0-9a-f]{32}$/).optional(),
})

export const pilotLocalActionRequestSchema = wireObject({
  basisKey: z.string().regex(/^[0-9a-f]{64}$/),
  linkId: z.string().trim().min(1).max(128),
  actionType: z.enum(['resume_delivery', 'open_delivery']),
  confirmed: z.boolean().optional(),
})

export const portfolioAnalysisSubmitSchema = wireObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  basisKey: z.string().regex(/^[0-9a-f]{64}$/),
  question: z.string().trim().min(1).max(600),
  projectId: z.string().trim().max(128).optional(),
  sourceFilter: z.enum(['all', 'local', 'team']).optional(),
  includeInactive: z.boolean().optional(),
  previous: z.string().regex(/^[0-9a-f]{32}$/).optional(),
})

export const traceDiagnosisSubmitSchema = wireObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  basisKey: z.string().regex(/^[0-9a-f]{64}$/),
  question: z.string().trim().min(1).max(600),
  previous: z.string().regex(/^[0-9a-f]{32}$/).optional(),
})
