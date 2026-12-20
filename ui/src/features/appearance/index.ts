import { defineAsyncComponent } from 'vue'

export { initializeAppearance, appearanceKey, botAvatarStyle, layoutWidth, shortViewport, scale, saveAppearance, saving } from './appearance'
export { preferredMotion, reduced } from './motion'
export const AppearanceSettings = defineAsyncComponent(() => import('./AppearanceSettings.vue'))
