import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.yss.bot.mobile',
  appName: 'YSS Bot',
  webDir: 'dist',
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
  },
  ios: {
    contentInset: 'never',
    scheme: 'App',
  },
  android: {
    allowMixedContent: false,
  },
}

export default config
