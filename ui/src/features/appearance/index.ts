import { defineAsyncComponent } from 'vue'

export { default as BotLiveAvatar } from './BotLiveAvatar.vue'

export { initializeAppearance, appearanceKey, botAvatarStyle, layoutWidth, shortViewport, scale, saveAppearance, saving } from './appearance'
export { preferredMotion, reduced } from './motion'
export const AppearanceSettings = defineAsyncComponent(() => import('./AppearanceSettings.vue'))
