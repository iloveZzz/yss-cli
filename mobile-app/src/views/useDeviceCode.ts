import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import {
  PairingRejectedError,
  requestPairingByCode,
  type DeviceCodeReview,
  type X25519IdentityKeyPair,
} from '@yss/mobile-e2ee'
import { discoverPairing, type PairingService } from '@/native/capacitor-bridge'
import { hasCredentials } from '@/stores/host-connectivity'
import { useMobileHubStore } from '@/stores/mobile-hub'

type Approval = Awaited<ReturnType<typeof requestPairingByCode>>

// Keep the code, provisional keys and approval local to this panel. Only the normal
// staged registration writes credentials to Keychain, after both sides have agreed.
export function useDeviceCode(
  device: Ref<string>,
  error: Ref<string>,
  submit: (uri: string, keys: X25519IdentityKeyPair) => Promise<void>,
) {
  const hub = useMobileHubStore()
  const panel = hub.pairing
  const target = panel?.repairId
  const digits = ref('')
  const status = ref<'idle' | 'discovering' | 'connecting' | 'review'>('idle')
  const services = ref<PairingService[]>([])
  const review = ref<DeviceCodeReview>()
  const confirmed = ref(false)
  const approved = ref(false)
  const remaining = computed(() =>
    review.value
      ? Math.max(0, Math.ceil((Date.parse(review.value.expiresAt) - Math.max(hub.nowTick, Date.now())) / 1000))
      : 0,
  )
  let active: AbortController | undefined
  let approval: Approval | undefined

  function reset(clear = true) {
    active?.abort()
    active = undefined
    services.value = []
    approval = undefined
    confirmed.value = approved.value = false
    review.value = undefined
    status.value = 'idle'
    if (clear) digits.value = ''
  }

  function stop(message: string) {
    reset()
    error.value = message
  }

  function valid(attempt: AbortController) {
    return active === attempt && !hub.appLocked && panel && hub.pairing === panel && !attempt.signal.aborted
  }

  async function finish() {
    if (!approval || !confirmed.value || !review.value || !active || !valid(active)) return
    if (Date.parse(review.value.expiresAt) <= Date.now()) return stop('配对已过期。请在工作台重新生成设备码。')
    const { pairingUri, deviceKeyPair } = approval
    reset()
    await submit(pairingUri, deviceKeyPair)
  }

  function confirm() {
    confirmed.value = true
    void finish()
  }

  async function request(attempt: AbortController, route: 'direct' | 'relay', url?: string) {
    status.value = 'connecting'
    const host = target ? hub.hosts[target] : undefined
    if (
      target &&
      (!host || !hasCredentials(host) || host.history.blockedFingerprint || host.history.pairingPending)
    )
      return stop('无法核实原设备。请在可信工作台检查设备登记。')
    try {
      const result = await requestPairingByCode({
        code: digits.value,
        deviceName: device.value,
        profile: host?.profile,
        route,
        url,
        signal: attempt.signal,
        onReview(data) {
          if (!valid(attempt)) return
          if (!target && hub.hosts[data.hostId]) return stop('主机已登记。请查询原登记或从原主机修复。')
          digits.value = ''
          review.value = data
          status.value = 'review'
        },
      })
      if (!valid(attempt)) return
      approval = result
      approved.value = true
      await finish()
    } catch (cause) {
      if (!valid(attempt)) return
      reset(route === 'relay' || !!review.value)
      error.value =
        cause instanceof PairingRejectedError ? cause.message : '未能核实工作台身份。请在可信工作台重新生成邀请。'
    }
  }

  function begin() {
    reset(false)
    error.value = ''
    active = new AbortController()
    return active
  }

  async function local() {
    if (digits.value.length !== 6) return
    const attempt = begin()
    status.value = 'discovering'
    const found = await discoverPairing(attempt.signal).catch(() => [])
    if (!valid(attempt)) return
    if (found.length === 1) return request(attempt, 'direct', found[0].url)
    services.value = found
    status.value = 'idle'
    if (!found.length)
      error.value = '未找到工作台。请检查同一 Wi-Fi、私网连接和本地网络权限，或选择远程查找、粘贴链接。'
  }

  function choose(service: PairingService) {
    if (!services.value.includes(service) || !service.url) return
    void request(begin(), 'direct', service.url)
  }

  function remote() {
    if (digits.value.length !== 6) return
    void request(begin(), 'relay')
  }

  function focusDigits(event: Event) {
    const field = event.target as HTMLInputElement
    field.setSelectionRange(field.value.length, field.value.length)
  }

  function paste(event: ClipboardEvent) {
    const text = event.clipboardData?.getData('text').normalize('NFKC').replace(/[\s-]/g, '')
    if (!text || !/^\d{6}$/.test(text)) return
    event.preventDefault()
    const field = event.target as HTMLInputElement
    field.value = text
    update(event)
  }

  function update(event: Event) {
    const field = event.target as HTMLInputElement
    const clean = field.value.normalize('NFKC').replace(/[\s-]/g, '')
    if (!/^\d{0,6}$/.test(clean)) {
      field.value = digits.value
      return
    }
    field.value = clean
    focusDigits(event)
    if (clean === digits.value) return
    reset(false)
    error.value = ''
    digits.value = clean
    if (clean.length === 6) {
      field.blur()
      if (hub.networkPath.kind !== 'cellular') void local()
    }
  }

  watch(remaining, (value) => {
    if (review.value && value <= 0) stop('配对已过期。请在工作台重新生成设备码。')
  })
  watch(
    () => hub.networkPath,
    () => {
      if (active) stop('网络已切换，请重新输入设备码。')
    },
  )
  onBeforeUnmount(() => reset())
  return {
    digits,
    status,
    services,
    review,
    approved,
    confirmed,
    remaining,
    reset,
    update,
    focusDigits,
    paste,
    local,
    choose,
    remote,
    confirm,
  }
}
