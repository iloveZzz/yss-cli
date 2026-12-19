import { defineAsyncComponent, h, type Component } from 'vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Button } from '@/components/ui/button'

// Defer secondary views only. Keep the surrounding dialog, focus trap and
// navigation mounted while a panel loads, including on a slow connection.
export function lazyPanel<T extends Component>(name: string, loader: () => Promise<{ default: T }>, back?: () => void) {
  return defineAsyncComponent<T>({
    loader,
    delay: 0, // LoadingSkeleton already delays its own feedback.
    loadingComponent: () => h(LoadingSkeleton, { label: '正在加载' + name }),
    errorComponent: {
      inheritAttrs: false,
      render: () => h('div', { role: 'alert', class: 'flex items-center gap-2 p-3 text-sm' }, [
        name + '加载失败，请重新打开。',
        back && h(Button, { type: 'button', variant: 'outline', onClick: back }, () => '返回'),
      ]),
    },
  })
}
