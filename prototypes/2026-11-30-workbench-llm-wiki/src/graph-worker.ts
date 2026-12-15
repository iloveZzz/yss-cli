import { arrange, type Layout } from './graph-layout'
self.onmessage = (event: MessageEvent<Layout>) => self.postMessage(arrange(event.data))
