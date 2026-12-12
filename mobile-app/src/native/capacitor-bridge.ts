import { App as CapApp } from '@capacitor/app'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { Network } from '@capacitor/network'
import { StatusBar, Style } from '@capacitor/status-bar'

export interface BiometricAuthResult {
  readonly verified: boolean
  readonly attestationId?: string
  readonly reason?: string
}

export interface SpeechSessionHandle {
  stop(): void
  cancel(): void
}

interface YssNativeSecurityPluginContract {
  secureSet(options: { key: string; value: string }): Promise<{ ok: boolean }>
  secureGet(options: { key: string }): Promise<{ value: string | null }>
  secureDelete(options: { key: string }): Promise<{ ok: boolean }>
  verifyBiometric(options: {
    title: string
    subtitle: string
    allowDevicePasscode: boolean
  }): Promise<BiometricAuthResult>
  startSpeechRecognition(): Promise<{ started: boolean }>
  stopSpeechRecognition(): Promise<void>
  cancelSpeechRecognition(): Promise<void>
  addListener(
    eventName: 'speechPartial',
    listenerFunc: (data: { text: string }) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'speechFinal',
    listenerFunc: (data: { text: string }) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'speechError',
    listenerFunc: (data: { code: 'permission_denied' | 'unsupported' | 'failed'; message: string }) => void,
  ): Promise<PluginListenerHandle>
}

const YssNativeSecurity = registerPlugin<YssNativeSecurityPluginContract>('YssNativeSecurity')

const SECURE_PREFIX = 'yss_mobile_sec_v1:'

export function isNativeCapacitor(): boolean {
  return Capacitor.isNativePlatform()
}

export function currentDevicePlatform(): 'ios' | 'android' | 'web' {
  const p = Capacitor.getPlatform()
  if (p === 'ios' || p === 'android') return p
  return 'web'
}

function requireStorage() {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('YssNativeSecurity')) {
    throw new Error('安全存储不可用，请使用安装好原生组件的手机版。')
  }
}
export async function secureStorageGet(key: string) {
  requireStorage()
  return (await YssNativeSecurity.secureGet({ key: SECURE_PREFIX + key })).value
}
export async function secureStorageSet(key: string, value: string) {
  requireStorage()
  if (!(await YssNativeSecurity.secureSet({ key: SECURE_PREFIX + key, value })).ok)
    throw new Error('安全存储失败。')
}
export async function secureStorageDelete(key: string) {
  requireStorage()
  if (!(await YssNativeSecurity.secureDelete({ key: SECURE_PREFIX + key })).ok)
    throw new Error('安全删除失败。')
}

/**
 * FR-05.2 / MOB-14 Biometric Verification Bridge:
 * - On Android native, invokes AndroidX `BiometricPrompt`:
 *   `allowDevicePasscode: false` (L3) enforces `BIOMETRIC_STRONG` ONLY (no PIN/password fallback).
 *   `allowDevicePasscode: true` (L2/AppLock) allows `BIOMETRIC_STRONG | DEVICE_CREDENTIAL`.
 */
export async function performBiometricVerification(input: {
  readonly title: string
  readonly subtitle: string
  readonly allowDevicePasscode: boolean
}): Promise<BiometricAuthResult> {
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('YssNativeSecurity')) {
    try {
      return await YssNativeSecurity.verifyBiometric({
        title: input.title,
        subtitle: input.subtitle,
        allowDevicePasscode: input.allowDevicePasscode,
      })
    } catch (err) {
      return {
        verified: false,
        reason: err instanceof Error ? err.message : '生物识别核验未通过或已取消。',
      }
    }
  }
  return { verified: false, reason: '当前设备缺少可用的生物识别验证器。' }
}

/**
 * FR-08 / MOB-08 On-Device Native Hold-to-Talk ASR:
 * - On Android native, invokes `android.speech.SpeechRecognizer` (`EXTRA_PREFER_OFFLINE = true`).
 * - Never auto-sends; caller appends transcript into composer draft for human verification.
 */
export function startHoldToTalkAsr(callbacks: {
  readonly onPartial: (text: string) => void
  readonly onFinal: (text: string) => void
  readonly onError: (code: 'permission_denied' | 'unsupported' | 'failed', message: string) => void
}): SpeechSessionHandle {
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('YssNativeSecurity')) {
    let disposed = false,
      stopping = false
    const handles: PluginListenerHandle[] = []
    const cleanupListeners = () => {
      if (disposed) return
      disposed = true
      for (const h of handles) void h.remove()
      handles.length = 0
    }
    void (async () => {
      try {
        handles.push(
          await YssNativeSecurity.addListener('speechPartial', (d) => {
            if (!disposed && d.text) callbacks.onPartial(d.text)
          }),
        )
        handles.push(
          await YssNativeSecurity.addListener('speechFinal', (d) => {
            if (!disposed && d.text) callbacks.onFinal(d.text)
            cleanupListeners()
          }),
        )
        handles.push(
          await YssNativeSecurity.addListener('speechError', (d) => {
            if (!disposed) callbacks.onError(d.code, d.message)
            cleanupListeners()
          }),
        )
        if (disposed || stopping) {
          for (const h of handles) void h.remove()
          return
        }
        await YssNativeSecurity.startSpeechRecognition()
        if (stopping || disposed) void YssNativeSecurity.cancelSpeechRecognition().catch(() => {})
      } catch (err) {
        if (!disposed) {
          const msg = err instanceof Error ? err.message : String(err)
          callbacks.onError(
            msg.includes('permission_denied') ? 'permission_denied' : 'failed',
            msg.includes('permission_denied')
              ? '尚未授予麦克风权限，请在系统应用设置中开启；键盘文字输入不受影响。'
              : '无法启动系统语音识别，请使用键盘输入。',
          )
          cleanupListeners()
        }
      }
    })()
    return {
      stop: () => {
        stopping = true
        void YssNativeSecurity.stopSpeechRecognition().catch(() => {})
      },
      cancel: () => {
        cleanupListeners()
        void YssNativeSecurity.cancelSpeechRecognition().catch(() => {})
      },
    }
  }

  callbacks.onError('unsupported', '语音不可用，请继续使用键盘输入。')
  return { stop() {}, cancel() {} }
}

export function subscribeAppLifecycle(callbacks: {
  readonly onBackground: () => void
  readonly onNetworkChange: (online: boolean) => void
  readonly onDeepLink: (url: string) => void
}): () => void {
  const nativeHandles: PluginListenerHandle[] = []

  if (Capacitor.isNativePlatform()) {
    const appearance = matchMedia('(prefers-color-scheme: dark)')
    const syncStyle = () => {
      void StatusBar.setStyle({ style: appearance.matches ? Style.Dark : Style.Light }).catch(() => {})
      void StatusBar.setBackgroundColor({ color: appearance.matches ? '#151D2B' : '#F0F5FB' }).catch(() => {})
    }
    syncStyle()
    appearance.addEventListener('change', syncStyle)
    nativeHandles.push({ remove: async () => appearance.removeEventListener('change', syncStyle) })
    void CapApp.addListener('pause', () => {
      callbacks.onBackground()
    }).then((h) => nativeHandles.push(h))
    void CapApp.addListener('appUrlOpen', ({ url }) => {
      if (url) callbacks.onDeepLink(url)
    }).then((h) => nativeHandles.push(h))
    void CapApp.getLaunchUrl().then((launch) => {
      if (launch?.url) callbacks.onDeepLink(launch.url)
    })
    void Network.getStatus().then((st) => callbacks.onNetworkChange(st.connected))
    void Network.addListener('networkStatusChange', (st) => {
      callbacks.onNetworkChange(st.connected)
    }).then((h) => nativeHandles.push(h))
  }

  const onVis = () => {
    if (document.visibilityState === 'hidden') {
      callbacks.onBackground()
    }
  }
  const onOnline = () => callbacks.onNetworkChange(true)
  const onOffline = () => callbacks.onNetworkChange(false)
  const onHashOrPop = () => {
    if (location.search.includes('hostId=')) {
      callbacks.onDeepLink(`yssbot://open${location.search}`)
    }
  }
  document.addEventListener('visibilitychange', onVis)
  window.addEventListener('online', onOnline)
  window.addEventListener('offline', onOffline)
  window.addEventListener('popstate', onHashOrPop)
  onHashOrPop()
  return () => {
    for (const h of nativeHandles) void h.remove()
    document.removeEventListener('visibilitychange', onVis)
    window.removeEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
    window.removeEventListener('popstate', onHashOrPop)
  }
}
