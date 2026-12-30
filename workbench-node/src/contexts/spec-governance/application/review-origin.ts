export type Pin = { entry: string; head: string; digest: string }
export type Origin = { pin: Pin; key: string }
export type PeerOrigin = Origin & { release: string; current: string; checked: string; owned: string[] }
export type MeasurementOrigin = Origin & { peer?: PeerOrigin; partition?: string; checked: string; testSet?: string; working?: string }
export type Checkout = { key: string; repository?: string; root?: string; branch?: string | null; inventory?: { status: string[]; recent?: Set<string>; changes: Map<string, string[]> } }
