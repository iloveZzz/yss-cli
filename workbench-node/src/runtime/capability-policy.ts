import { WorkbenchError } from '../protocol.js'

export interface PlatformIdentity {
  readonly platform: NodeJS.Platform
  readonly arch: string
}

export const BASE_CAPABILITIES = [
  'project-registration',
  'spec-registration',
  'spec-read',
  'spec-reader',
  'receipts',
  'bot-cli-v1',
  'dsh-view',
  'dsh-runtime-only-v1',
  'protocol-append-only',
  'async-io-health-v1',
  'realtime-topics-v1',
  'realtime-topics-v2',
  'gui-control-v1',
] as const

export const DELIVERY_PLATFORM_CAPABILITIES = [
  'spec-file-edit',
  'dsh-review',
  'dsh-proposal',
  'bot-delivery',
  'scoped-verifier',
  'unified-queue',
  'bot-mandate',
  'mr-triage',
] as const

export type WorkbenchCapability =
  | (typeof BASE_CAPABILITIES)[number]
  | (typeof DELIVERY_PLATFORM_CAPABILITIES)[number]

/**
 * Single authoritative source for platform eligibility and server capability flags.
 * Replaces scattered `process.platform === 'darwin' && process.arch === 'arm64'` checks
 * across HTTP routes, session handshakes, job visibility, and DSH view grants.
 */
export class CapabilityPolicy {
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly isDeliveryPlatform: boolean
  private readonly capabilitySet: ReadonlySet<string>
  private readonly capabilityList: readonly WorkbenchCapability[]

  constructor(identity: PlatformIdentity = { platform: process.platform, arch: process.arch }) {
    this.platform = identity.platform
    this.arch = identity.arch
    this.isDeliveryPlatform = identity.platform === 'darwin' && identity.arch === 'arm64'
    this.capabilityList = this.isDeliveryPlatform
      ? [...BASE_CAPABILITIES, ...DELIVERY_PLATFORM_CAPABILITIES]
      : [...BASE_CAPABILITIES]
    this.capabilitySet = new Set(this.capabilityList)
  }

  capabilities(): WorkbenchCapability[] {
    return [...this.capabilityList]
  }

  defaultDshReadOnly(): boolean {
    return !this.isDeliveryPlatform
  }

  canDeliver(): boolean {
    return this.isDeliveryPlatform
  }

  has(capability: string): boolean {
    return this.capabilitySet.has(capability)
  }

  assertSupported(capability: string, description?: string): void {
    if (this.capabilitySet.has(capability)) return
    const label = description ? `（${description}）` : ''
    throw new WorkbenchError(
      'CAPABILITY_UNSUPPORTED',
      `当前工作台服务不支持能力 ${capability}${label}，请升级工作台服务或在受支持平台运行。`,
      501,
      { requiredCapability: capability },
    )
  }
}
