import { contextBridge, ipcRenderer } from 'electron'

function openExternalLink(event: MouseEvent) {
  if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return
  const link = event.composedPath().find(node => node instanceof HTMLAnchorElement)
  if (!link || link.target.toLowerCase() !== '_blank' || link.hasAttribute('download') ||
      !['http:', 'https:'].includes(link.protocol) || link.origin === location.origin) return
  event.preventDefault()
  ipcRenderer.send('yss:desktop-open-external-link', link.href)
}

window.addEventListener('click', openExternalLink)
window.addEventListener('auxclick', openExternalLink)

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
