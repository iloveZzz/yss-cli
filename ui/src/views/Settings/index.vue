<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import DshAccessSettings from './components/DshAccessSettings.vue'
import HomeManager from './components/HomeManager.vue'
import ProjectRegistrations from './components/ProjectRegistrations.vue'
import ComposerPreferences from './components/ComposerPreferences.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { Alert } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { computed, onBeforeUnmount, onMounted, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Check, Copy } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldLabel } from '@/components/ui/field'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import EngineeringPanel from '@/components/EngineeringPanel.vue'
import ExternalLinks from '@/components/ExternalLinks.vue'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { ExtensionManager, extensionHost } from '@/features/desktop-extensions'
import { AppearanceSettings } from '@/features/appearance'
import PrivateDraftRecovery from './components/PrivateDraftRecovery.vue'
import BackupForms from './components/BackupForms.vue'
import CuaSettingsPanel from './components/CuaSettingsPanel.vue'
import DelegationGuardrailsCard from './components/DelegationGuardrailsCard.vue'
import MobileDevicesSettingsPanel from './components/MobileDevicesSettingsPanel.vue'
import OpenUiModelSettingsCard from './components/OpenUiModelSettingsCard.vue'
import PiSettingsPanel from './components/PiSettingsPanel.vue'
import StorageMaintenance from './components/StorageMaintenance.vue'
import { dshReadOnlyView, dshWorkbenchView } from '@/services/workbench'
import { ensureNodeSession, formatCliDataDirFlag, nodeSession } from '@/services/workbench-session-info'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useSystemInfo } from './hooks/useSystemInfo'
import { byteLabel } from './schemas/system'
import { piCapabilityLabels, piCommandCapability, piRuntimeAvailable, restartWorkbench, readableValue } from '@/services/workbench-platform'
const { info, readAt, loading, error, refresh } = useSystemInfo()
const homes = useTemplateRef<InstanceType<typeof HomeManager>>('homes')
const registrations = useTemplateRef<InstanceType<typeof ProjectRegistrations>>('registrations')
const extensions = useTemplateRef<InstanceType<typeof ExtensionManager>>('extensions')
const route = useRoute()
const router = useRouter()
const { sourceState } = useWorkbench()
const canManagePi = computed(() => {
  const stalled = (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled'
  return !dshWorkbenchView.value && !stalled
})
const groups = [
  { value: 'general', label: '本机与诊断' },
  { value: 'projects', label: '工程登记' },
  { value: 'homes', label: '产品 Home' },
  { value: 'appearance', label: '外观' },
  { value: 'composer', label: '输入与发送' },
  { value: 'pi', label: 'Pi 与扩展' },
  { value: 'extensions', label: '扩展组件' },
  { value: 'cua', label: '桌面控制' },
  { value: 'mobile', label: '移动设备' },
  { value: 'backup', label: '备份与恢复' },
  { value: 'storage', label: '存储维护' },
  { value: 'engineering', label: '工程维护' },
  { value: 'external', label: '研发关联' }
]
const visibleGroups = computed(() => {
  if (dshReadOnlyView.value) return groups.filter(item => ['general', 'appearance'].includes(item.value))
  if (dshWorkbenchView.value) return groups.filter(item =>
    !['pi', 'composer', 'extensions', 'mobile', 'backup', 'storage'].includes(item.value))
  return extensionHost || route.query.section === 'extensions'
    ? groups : groups.filter(item => item.value !== 'extensions')
})
const group = computed(() =>
  visibleGroups.value.some(item => item.value === route.query.section)
    ? String(route.query.section)
    : route.query.operation && !dshReadOnlyView.value
      ? 'engineering'
      : 'general'
)
// Defer tool discovery, device listeners and engineering requests until the
// corresponding tab opens. Keep visited forms mounted to retain local drafts.
function returnToConversation() {
  void router.replace({ name: 'workbench-bots', query: {
    conversation: typeof route.query.fromBot === 'string' ? route.query.fromBot : undefined, focusInput: '1',
  } })
}
useEventListener(document, 'keydown', event => {
  if (group.value === 'composer' && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing &&
    !document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) returnToConversation()
})
const visited = reactive(new Set<string>())
watch(group, value => { visited.add(value) }, { immediate: true })
const management = computed(() => group.value === 'projects' ? registrations.value : group.value === 'homes' ? homes.value : group.value === 'extensions' ? extensions.value : null)
registerWorkbenchRouteReads({
  busy: computed(() => management.value?.refreshing ?? loading.value),
  readAt: computed(() => group.value === 'extensions' ? extensions.value?.readAt : management.value ? undefined : readAt.value),
  refresh: () => management.value ? management.value.refresh() : refresh()
})
function refreshTools() {
  return refresh()
}
const pageActionsInToolbar = useDshPageActions(() => group.value === 'general' && !dshReadOnlyView.value
  ? [{ id: 'diagnose', label: loading.value ? '诊断中…' : '重新诊断', disabled: loading.value, run: refreshTools }]
  : group.value === 'projects' && !dshReadOnlyView.value
    ? [{ id: 'init-project', label: '初始化工程', focusContent: true, run: () => router.push('/settings?operation=init') }]
    : [])
function selectGroup(value: string | number) {
  if (typeof value === 'string' && value !== route.query.section)
    void router.push({ query: {
      ...route.query, section: value, home: undefined, wikiReturn: undefined, agentReturn: undefined, projectReturn: undefined
    } })
}
const toolRoot = shallowRef('')
const restarting = shallowRef(false)
const restartAccepted = shallowRef(false)
const restartError = shallowRef('')
const restartNotice = shallowRef('')
async function restart() {
  if (restarting.value || restartAccepted.value) return
  restarting.value = true
  restartError.value = ''
  try {
    restartNotice.value = (await restartWorkbench(toolRoot.value)).message
    restartAccepted.value = true
  } catch (cause) {
    restartError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    restarting.value = false
  }
}
const storageLabels: Record<string, string> = {
  schemaVersion: '数据结构版本',
  blobBytes: '内容快照',
  recordBytes: '草稿与运行记录',
  eventBytes: '执行日志'
}
const measurements = computed(() => Object.entries(info.value?.storage ?? {}))
const piCapabilities = computed(() => {
  const runtime = info.value?.pi
  return runtime ? [
    { label: '沙箱离线命令', ...piCommandCapability(runtime, 'sandbox') },
    { label: '本机命令', ...piCommandCapability(runtime, 'host') }
  ] : []
})
const desktopSettingsUrl = (window as Window & { __YSS_DESKTOP_SETTINGS_URL__?: string }).__YSS_DESKTOP_SETTINGS_URL__
const dataDirCopied = shallowRef(false)
let dataDirCopyTimer: ReturnType<typeof setTimeout> | undefined
const dataDirKindLabel = computed(() => {
  if (dshReadOnlyView.value || nodeSession.value?.isDefaultDataDir === undefined) return ''
  return nodeSession.value.isDefaultDataDir ? '默认目录' : '自定义目录'
})
onMounted(() => {
  void ensureNodeSession()
})
onBeforeUnmount(() => {
  if (dataDirCopyTimer) clearTimeout(dataDirCopyTimer)
})
async function copyDataDirFlag() {
  const dir = info.value?.dataDir
  if (!dir || dshReadOnlyView.value) return
  try {
    await navigator.clipboard.writeText(formatCliDataDirFlag(dir))
    dataDirCopied.value = true
    if (dataDirCopyTimer) clearTimeout(dataDirCopyTimer)
    dataDirCopyTimer = setTimeout(() => {
      dataDirCopied.value = false
    }, 2000)
  } catch {
    dataDirCopied.value = false
  }
}
function openCuaManagement() {
  void router.push({
    query: {
      ...route.query,
      section: 'cua',
      action: undefined,
    }
  })
}
function openPiManagement(install = false) {
  void router.push({
    query: {
      ...route.query,
      section: 'pi',
      ...(install ? { action: 'install' } : { action: undefined })
    }
  })
}
function installUrl(tool: 'git' | 'gh' | 'glab' | 'missing') {
  if (!desktopSettingsUrl) return undefined
  const url = new URL(desktopSettingsUrl)
  url.searchParams.set('tools', tool)
  return url.href
}
function installableTool(name: string): 'git' | 'gh' | 'glab' | undefined {
  const id = name.toLowerCase()
  return id === 'git' || id === 'gh' || id === 'glab' ? id : undefined
}
</script>
<template>
  <div class="page-heading">
    <WorkbenchBreadcrumb title="本机设置" />
    <Button v-if="group==='composer'" variant="outline" @click="returnToConversation">返回对话</Button>
    <div v-else-if="group==='appearance'" id="appearance-actions" />
    <template v-else-if="group === 'projects' || group === 'homes'">
      <Button v-if="group === 'projects' && !pageActionsInToolbar && !dshReadOnlyView" as-child variant="outline">
        <RouterLink to="/settings?operation=init">初始化工程</RouterLink>
      </Button>
    </template>
    <Button v-else-if="group === 'extensions'" variant="outline" :disabled="!extensionHost || extensions?.refreshing || dshWorkbenchView" @click="extensions?.refresh()">
      <LoadingIndicator :active="!!extensions?.refreshing" />刷新状态
    </Button>
    <Button v-else-if="!pageActionsInToolbar && !dshReadOnlyView" variant="outline" :disabled="loading" @click="refreshTools">
      <LoadingIndicator :active="loading && !!info" />
      {{ loading ? '诊断中…' : '重新诊断' }}
    </Button>
  </div>
  <Tabs :model-value="group" :unmount-on-hide="false" activation-mode="manual" @update:model-value="selectGroup">
    <TabsList v-scroll-edges.tabs moving-indicator class="settings-navigation segmented-tabs scroll-fade-x" aria-label="设置分组">
      <TabsTrigger v-for="item in visibleGroups" :key="item.value" :value="item.value">{{ item.label }}</TabsTrigger>
    </TabsList>
    <TabsContent v-if="group === 'projects'" value="projects" class="min-w-0">
      <ProjectRegistrations ref="registrations" />
    </TabsContent>
    <TabsContent v-if="group === 'homes'" value="homes" class="min-w-0">
      <Alert v-if="dshReadOnlyView" role="status">DSH 只读会话无法读取仓库地图。请在本机工作台的「本机设置 → 产品 Home」中核对绑定。</Alert>
      <HomeManager v-else ref="homes" />
    </TabsContent>
    <TabsContent v-if="group==='appearance'" value="appearance" class="min-w-0">
      <AppearanceSettings />
    </TabsContent>
    <TabsContent v-if="group==='composer'" value="composer" class="min-w-0"><ComposerPreferences /></TabsContent>
    <Alert v-if="error && group!=='extensions' && group!=='projects' && group!=='homes' && group!=='appearance' && group!=='composer'" class="notice error" role="alert" variant="destructive">{{ error }}</Alert>
    <TabsContent v-if="visited.has('general')" value="general" class="min-w-0">
      <DshAccessSettings />
      <Card v-if="info" class="platform-section block gap-0 py-0 shadow-none" :aria-busy="loading">
        <div class="section-heading">
          <h2>本机工作台</h2>
          <Badge variant="outline">YSS {{ info.version.version }}</Badge>
        </div>
        <div class="scroll-frame">
          <div v-scroll-edges.frame class="table-scroll" tabindex="0" role="region" aria-label="本机运行信息">
          <Table class="spec-table settings-facts">
            <TableCaption class="sr-only">
              本机工作台运行与存储信息
            </TableCaption>
            <TableBody>
              <TableRow>
                <TableHead scope="row">运行平台</TableHead>
                <TableCell>{{ info.version.target }}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row">服务构建</TableHead>
                <TableCell class="break-all">
                  {{ info.version.source.commit?.slice(0, 10) || '未记录提交' }}
                  {{ info.version.source.state === 'modified' ? '· 含本地改动' : info.version.source.state === 'snapshot' ? '· 本地快照' : '' }}
                  <span v-if="info.version.source.snapshot" :title="info.version.source.snapshot"> · 程序摘要 {{ info.version.source.snapshot.slice(0, 12) }}</span>
                  <span v-if="info.version.source.builtAt"> · {{ new Date(info.version.source.builtAt).toLocaleString() }}</span>
                </TableCell>
              </TableRow>
              <TableRow v-if="info.channelCapabilities?.length">
                <TableHead scope="row">频道协作能力</TableHead>
                <TableCell>
                  <div v-for="{ host, name, capabilities: cap } in info.channelCapabilities" :key="host">
                    <strong>{{ name }}</strong> · {{ cap ? [cap.coordinate && '主持', cap.delegate && '派工', cap.receiveDelegation && '接手',
                      cap.receiveSummary && '接收回执', cap.reportMatter && '报告事项', cap.managedWorkspaceWrite && '受管写入'].filter(Boolean).join('、') : '未开放' }}
                  </div>
                  <p class="text-muted-foreground">实际可用范围还取决于模型、成员设置和事项授权。</p>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row">数据目录</TableHead>
                <TableCell class="path-text">
                  <div class="data-dir-cell">
                    <span>{{ info.dataDir }}</span>
                    <Badge
                      v-if="dataDirKindLabel"
                      :variant="nodeSession?.isDefaultDataDir === false ? 'outline' : 'secondary'"
                      :class="{ 'warning-text': nodeSession?.isDefaultDataDir === false }"
                    >
                      {{ dataDirKindLabel }}
                    </Badge>
                    <Button
                      v-if="!dshReadOnlyView && info.dataDir"
                      type="button"
                      size="sm"
                      variant="outline"
                      @click="copyDataDirFlag"
                    >
                      <Check v-if="dataDirCopied" class="size-3.5" aria-hidden="true" />
                      <Copy v-else class="size-3.5" aria-hidden="true" />
                      {{ dataDirCopied ? '已复制 --data-dir' : '复制 --data-dir' }}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row">运行程序</TableHead>
                <TableCell class="path-text">{{ info.executable }}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row">数据库</TableHead>
                <TableCell>{{ byteLabel(info.databaseBytes) }}</TableCell>
              </TableRow>
              <TableRow v-for="[key, value] in measurements" :key="key">
                <TableHead scope="row">{{ storageLabels[key] ?? key }}</TableHead>
                <TableCell>
                  {{
                    typeof value === 'number' && /bytes|size/i.test(key)
                      ? byteLabel(value)
                      : readableValue(value)
                  }}
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row">模板 Bundle</TableHead>
                <TableCell class="path-text">{{ info.version.bundleDigest }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          </div>
        </div>
        <div class="tools-heading">
          <h3>本机工具</h3>
          <Button v-if="desktopSettingsUrl" as-child variant="outline" size="sm">
            <a :href="installUrl('missing')">安装缺失工具</a>
          </Button>
        </div>
        <p v-if="!desktopSettingsUrl" class="muted tools-help">请在本机安装工具后重新诊断；桌面版可在本机设置中安装。</p>
        <div class="scroll-frame">
          <div v-scroll-edges.frame class="table-scroll" tabindex="0" role="region" aria-label="本机工具状态">
          <Table class="spec-table tools-table">
            <TableCaption class="sr-only">
              Git、助手运行时与远端平台工具
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">工具</TableHead>
                <TableHead scope="col">状态</TableHead>
                <TableHead scope="col">版本或处理提示</TableHead>
                <TableHead scope="col">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="dshWorkbenchView && info.dsh">
                <TableHead scope="row">DeepSeek Harness</TableHead>
                <TableCell><Badge variant="outline">{{ info.dsh.available ? '可用' : '未就绪' }}</Badge></TableCell>
                <TableCell>
                  <p>{{ [info.dsh.version, info.dsh.model?.id].filter(Boolean).join(' · ') }}</p>
                  <p v-if="info.dsh.message">{{ info.dsh.message }}</p>
                </TableCell>
                <TableCell>在 DSH 中配置</TableCell>
              </TableRow>
              <TableRow v-if="!dshWorkbenchView && info.pi">
                <TableHead scope="row">Pi Agent</TableHead>
                <TableCell>
                  <Badge variant="outline" :class="{ 'warning-text': !piRuntimeAvailable(info.pi) }">
                    基础作业{{ piCapabilityLabels[info.pi.capabilities?.pi.state ?? (info.pi.available ? 'available' : 'blocked')] }}
                  </Badge>
                </TableCell>
                <TableCell>
                  <p v-if="info.pi.version || info.pi.executable || info.pi.model" class="path-text">
                    {{ [info.pi.version ?? (info.pi.executable ? '版本未知' : undefined), info.pi.executable, info.pi.model && `${info.pi.model.provider} / ${info.pi.model.id}`].filter(Boolean).join(' · ') }}
                  </p>
                  <p v-if="info.pi.capabilities?.pi.reason || info.pi.message">{{ info.pi.capabilities?.pi.reason || info.pi.message }}</p>
                  <dl v-if="piCapabilities.length" class="grid gap-1">
                    <div v-for="capability in piCapabilities" :key="capability.label">
                      <dt class="inline">{{ capability.label }}</dt>
                      <dd class="ml-2 inline" :class="{ 'warning-text': capability.state === 'blocked' }">
                        {{ piCapabilityLabels[capability.state] }}<template v-if="capability.reason"> · {{ capability.reason }}</template>
                      </dd>
                    </div>
                  </dl>
                </TableCell>
                <TableCell>
                  <Button
                    variant="outline"
                    size="sm"
                    @click="openPiManagement(canManagePi && !info.pi.executable)"
                  >
                    {{ !canManagePi ? '查看状态' : info.pi.executable ? '管理与扩展' : '安装与配置' }}
                  </Button>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row">桌面控制（Cua Driver）</TableHead>
                <TableCell>
                  <Badge variant="outline">按需启用</Badge>
                </TableCell>
                <TableCell>检查驱动状态、macOS 系统权限、桌面占用和隔离浏览器档案。</TableCell>
                <TableCell>
                  <Button variant="outline" size="sm" @click="openCuaManagement">
                    {{ canManagePi ? '诊断与配置' : '查看状态' }}
                  </Button>
                </TableCell>
              </TableRow>
              <TableRow v-for="tool in info.tools" :key="tool.name">
                <TableHead scope="row">{{ tool.name }}</TableHead>
                <TableCell>
                  <Badge variant="outline" :class="{ 'warning-text': !tool.available }">
                    {{ tool.available ? '可用' : '不可用' }}
                  </Badge>
                </TableCell>
                <TableCell>{{ [tool.version || tool.message || '请核对本机安装', tool.path].filter(Boolean).join(' · ') }}</TableCell>
                <TableCell>
                  <Button v-if="desktopSettingsUrl && !tool.available && !tool.path && installableTool(tool.name)" as-child variant="outline" size="sm">
                    <a :href="installUrl(installableTool(tool.name)!)">安装</a>
                  </Button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          </div>
        </div>
        <Collapsible v-if="!dshWorkbenchView" class="advanced-settings" :unmount-on-hide="false">
          <CollapsibleTrigger>程序重启</CollapsibleTrigger>
          <CollapsibleContent>
            <form class="form-stack" aria-label="重启工作台" @submit.prevent="restart">
              <Field class="gap-1.5">
                <FieldLabel for="tool-root">新版工具目录（可选）</FieldLabel>
                <Input
                  id="tool-root"
                  v-model="toolRoot"
                  name="toolRoot"
                  spellcheck="false"
                  autocorrect="off"
                  autocapitalize="none"
                  placeholder="沿用当前运行程序"
                  :disabled="restarting || restartAccepted"
                />
              </Field>
              <p class="muted">活动作业结束后使用新会话重新打开，已保存的编辑草稿可恢复。</p>
              <Alert v-if="restartError" variant="destructive" class="notice error">{{ restartError }}</Alert>
              <Alert v-else-if="restartNotice" role="status" class="notice">{{ restartNotice }}</Alert>
              <div class="form-actions">
                <Button type="submit" variant="outline" :disabled="restarting || restartAccepted">
                  <LoadingIndicator :active="restarting" />
                  {{ restarting ? '正在安排重启…' : restartAccepted ? '已安排重启' : '重启工作台' }}
                </Button>
              </div>
            </form>
          </CollapsibleContent>
        </Collapsible>
        <Collapsible>
          <CollapsibleTrigger>原始诊断数据</CollapsibleTrigger>
          <CollapsibleContent>
            <pre v-scroll-edges class="diagnostic-raw scroll-fade-y">{{ readableValue(info) }}</pre>
          </CollapsibleContent>
        </Collapsible>
      </Card>
      <LoadingSkeleton
        v-else-if="loading"
        class="platform-section"
        variant="table"
        :rows="6"
        label="正在读取本机信息"
      />
      <PrivateDraftRecovery v-if="group === 'general' && !dshWorkbenchView" />
      <OpenUiModelSettingsCard v-if="!dshWorkbenchView" />
      <DelegationGuardrailsCard v-if="!dshWorkbenchView" />
    </TabsContent>
    <TabsContent v-if="!dshWorkbenchView && visited.has('pi')" value="pi" class="min-w-0"><PiSettingsPanel :active="group === 'pi'" /></TabsContent>
    <TabsContent v-if="visited.has('extensions')" value="extensions" class="min-w-0">
      <ExtensionManager ref="extensions" :active="group === 'extensions'" />
    </TabsContent>
    <TabsContent v-if="visited.has('cua')" value="cua" class="min-w-0"><CuaSettingsPanel :active="group === 'cua'" /></TabsContent>
    <TabsContent v-if="visited.has('mobile')" value="mobile" class="min-w-0"><MobileDevicesSettingsPanel :active="group === 'mobile'" /></TabsContent>
    <TabsContent v-if="visited.has('backup')" value="backup" class="min-w-0"><BackupForms /></TabsContent>
    <TabsContent v-if="visited.has('storage')" value="storage" class="min-w-0"><StorageMaintenance :active="group === 'storage'" /></TabsContent>
    <TabsContent v-if="visited.has('engineering')" value="engineering" class="min-w-0">
      <EngineeringPanel :key="String(route.query.operation ?? '')" :root-path="typeof route.query.root === 'string' ? route.query.root : undefined" />
    </TabsContent>
    <TabsContent v-if="visited.has('external')" value="external" class="min-w-0"><ExternalLinks /></TabsContent>
  </Tabs>
</template>
<style scoped>
.settings-navigation {
  display: flex;
  width: 100%;
  margin-bottom: 12px;
}
.settings-facts :deep(th) {
  width: 150px;
  white-space: nowrap;
  font-weight: 500;
}
.settings-facts :deep(td) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.data-dir-cell {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
@media (width < 720px) {
  .settings-facts :deep(th) {
    width: 105px;
    white-space: normal;
  }
}
.tools-heading {
  margin: 24px 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.tools-help { margin: 0 0 10px; }
.tools-table {
  min-width: 430px;
}
.tools-table :deep(td:last-child) {
  white-space: normal;
}
.advanced-settings {
  margin-top: 20px;
  border-top: 1px solid var(--yss-colors-border);
  padding-top: 8px;
}
.diagnostic-raw {
  padding: 14px;
  background: var(--brand-color-bg-layout);
  border-radius: 8px;
  max-height: 36rem;
  overflow: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
