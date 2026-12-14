import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

interface NativePairing {
  publishPairService(network: string, name: string, port: number): (stop: boolean) => boolean
}

/** One scoped DNS-SD registration per active invitation. Only its random name and v=1 are published. */
export function publishPairService(network: string, name: string, port: number, unavailable: () => void) {
  if (process.platform !== 'darwin' || !/^en\d+$/.test(network)) throw new Error('需要已授权的私网接口。')
  const native = require('../../../build/Release/workbench_lock.node') as NativePairing
  const pollOrStop = native.publishPairService(network, name, port)
  const timer = setInterval(() => {
    if (!pollOrStop(false)) {
      clearInterval(timer)
      unavailable()
    }
  }, 350).unref()
  return () => {
    clearInterval(timer)
    pollOrStop(true)
  }
}
