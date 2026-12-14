export type DesktopServiceAction = 'status' | 'enable' | 'cancel' | 'disable' | 'login' | 'stop' | 'quit' | 'tray' | 'start'

interface ServiceTask {
  id: string
  jobId: string
  title: string
  status: string
}

interface ServiceDevice {
  id: string
  name: string
}

interface StopReceipt {
  id: string
  actor: string
  at: string
  reason: 'stop' | 'quit' | 'switch' | 'restart'
  tasks: (ServiceTask & { result: string })[]
  devices: ServiceDevice[]
  service: 'pending' | 'stopped'
  verifiedAt?: string
}

export interface DesktopServiceView {
  revision: string
  mode: 'desktop' | 'daemon' | 'external' | 'stopped' | 'unknown'
  waiting: boolean
  persistent: boolean
  failure?: string
  changed?: boolean
  login: { enabled: boolean, requested?: boolean, available: boolean, notice: string }
  tasks: ServiceTask[]
  desktopTasks: ServiceTask[]
  devices: ServiceDevice[]
  records: StopReceipt[]
}

interface DesktopServiceBridge {
  platform: string
  manageService?: (input: {
    action: DesktopServiceAction
    revision?: string
    interrupt?: boolean
    enabled?: boolean
  }) => Promise<{ view?: DesktopServiceView, error?: string }>
  onServiceChanged?: (listener: () => void) => () => void
}

const navigation = (window as Window & { yssDesktopNavigation?: DesktopServiceBridge }).yssDesktopNavigation
export const desktopService = navigation?.platform === 'darwin' && navigation.manageService
  ? { run: navigation.manageService, subscribe: navigation.onServiceChanged }
  : undefined
