import { z } from 'zod'
import { WorkbenchError } from '../protocol.js'

/**
 * Append-Only cross-process wire object schema helper (FR-01).
 * Strips unrecognized extra fields instead of failing with 400 so older/newer
 * clients and servers can interoperate across minor version drift.
 */
export function wireObject<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape)
}

/**
 * Fail-Closed high-sensitivity security constraint parser (FR-02).
 * Rejects unrecognized security constraint keys on write/authorization payloads
 * so an older server never silently ignores tightened constraints from a newer client.
 */
export function parseSecurityConstraintObject<T extends z.ZodRawShape>(
  shape: T,
  input: unknown,
  label: string,
): z.infer<z.ZodObject<T>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new WorkbenchError('INVALID_INPUT', `${label}格式无效。`, 400)
  }
  const allowed = new Set(Object.keys(shape))
  const unknownKeys = Object.keys(input as Record<string, unknown>).filter(key => !allowed.has(key))
  if (unknownKeys.length > 0) {
    throw new WorkbenchError(
      'UNSUPPORTED_SECURITY_CONSTRAINT',
      `当前工作台服务无法识别${label}中的安全约束字段（${unknownKeys.join(', ')}），已拒绝执行。请升级工作台服务后重试。`,
      400,
      { unknownKeys: unknownKeys.join(',') },
    )
  }
  return z.object(shape).parse(input)
}

/**
 * Server-side Fail-Closed guard for newly introduced mandatory security constraints (FR-02).
 * Rejects legacy clients that omit a mandatory security field with HTTP 426 Upgrade Required.
 */
export function assertMandatorySecurityConstraints(
  input: Record<string, unknown>,
  mandatoryKeys: readonly string[],
  label: string,
): void {
  const missing = mandatoryKeys.filter(key => input[key] === undefined || input[key] === null)
  if (missing.length > 0) {
    throw new WorkbenchError(
      'CLIENT_UPGRADE_REQUIRED',
      `客户端版本过旧，缺少${label}必需的安全约束字段（${missing.join(', ')}）。请升级客户端后重试。`,
      426,
      { missingConstraints: missing.join(',') },
    )
  }
}

/**
 * Client-side pre-flight capability gate (FR-02).
 * Blocks dispatching a request that relies on a capability absent from the server handshake.
 */
export function assertServerCapability(
  advertisedCapabilities: readonly string[] | undefined,
  requiredCapability: string,
  actionLabel?: string,
): void {
  if (advertisedCapabilities?.includes(requiredCapability)) return
  const suffix = actionLabel ? `（${actionLabel}）` : ''
  throw new WorkbenchError(
    'CAPABILITY_UNSUPPORTED',
    `当前连接的工作台服务未声明能力 ${requiredCapability}${suffix}，请先升级工作台服务。`,
    501,
    { requiredCapability },
  )
}
