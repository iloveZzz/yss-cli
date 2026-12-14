import { Capacitor, registerPlugin } from '@capacitor/core'
import { ref } from 'vue'

type Kind = 'selection' | 'light' | 'success' | 'warning' | 'error'
const native = registerPlugin<{ play(options: { kind: Kind }): Promise<void> }>('YssInteractionFeedback')
const preference = 'yss.interaction.haptics'
export const hapticsEnabled = ref(true)
try {
  hapticsEnabled.value = localStorage.getItem(preference) !== 'off'
} catch {
  /* Settings may be ephemeral in a restricted WebView. */
}

export function setHaptics(value: boolean) {
  hapticsEnabled.value = value
  try {
    localStorage.setItem(preference, value ? 'on' : 'off')
  } catch {
    /* The in-memory setting still applies. */
  }
  if (value) feedback('selection')
}

let last = -Infinity
export function feedback(kind: Kind) {
  if (Capacitor.getPlatform() !== 'ios' || !hapticsEnabled.value || document.hidden) return
  const now = performance.now()
  if ((kind === 'selection' || kind === 'light') && now - last < 65) return
  last = now
  void native.play({ kind }).catch(() => {}) // Older native shells have no feedback plugin.
}
