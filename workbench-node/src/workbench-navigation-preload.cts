import { contextBridge, ipcRenderer } from 'electron'

let pending: string | undefined
let receive: ((route: string) => void) | undefined
ipcRenderer.on('yss:desktop-spec-navigation', (_event, route: string) => {
  if (receive) receive(route)
  else pending = route
})
contextBridge.exposeInMainWorld('yssDesktopNavigation', {
  onSpecNavigation: (listener: (route: string) => void) => {
    receive = listener
    if (pending !== undefined) {
      const route = pending
      pending = undefined
      listener(route)
    }
  },
})
