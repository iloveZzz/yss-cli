import { BrainCircuit, MonitorCog } from '@lucide/vue'
import type { ExtensionJob } from './api'

export const extensions = {
  'claude-mem': {
    name: '本地增强检索',
    icon: BrainCircuit,
    description: '在本机按语义查找工程资料和记忆。未安装时仍可使用基础搜索。',
  },
  'cua-driver': {
    name: '桌面控制驱动',
    icon: MonitorCog,
    description: '让助手操作授权的桌面应用。安装后还需检查辅助功能和屏幕录制权限。',
  },
}
export const sourceLabels = { managed: '已安装', missing: '未安装', external: '外部安装', broken: '需修复' }
export const actionLabels = { install: '安装', update: '更新', rollback: '回滚', uninstall: '卸载' }
export const phaseLabels: Record<ExtensionJob['phase'], string> = {
  downloading: '正在下载', verifying: '正在校验', installing: '正在安装',
  done: '操作完成', cancelled: '已取消', failed: '操作失败',
}
