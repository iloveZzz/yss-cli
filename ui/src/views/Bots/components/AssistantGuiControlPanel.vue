<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Check, Search, X } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import HelpTip from '@/components/HelpTip.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  updateBotOptions,
  type Assistant,
  type BotConfiguration,
} from '@/services/workbench-bots'
import {
  clearCuaIsolatedProfile,
  defaultAssistantGuiControl,
  getCuaRuntimeStatus,
  getGuiBrowserProfileModeLabels,
  guiControlLevelDescriptions,
  guiControlLevelLabels,
  guiControlLevelRank,
  guiControlLevels,
  guiControlLevelShortLabels,
  listCuaRunningApps,
  type AssistantGuiControlConfig,
  type BotGuiControlLevel,
  type GuiBrowserProfileMode,
  type GuiIsolatedProfileSummary,
  type GuiLeaseHolderSummary,
  type GuiNativeAppAllowEntry,
  type GuiRunningApp,
} from '@/services/workbench-cua'
import { isDesktopEmbeddedBrowserAvailable } from '@/services/desktop-browser'

const props = defineProps<{
  bot: Assistant
  configuration?: BotConfiguration
  readOnly?: boolean
}>()
const emit = defineEmits<{ changed: [] }>()
const isDesktopEmbedded = isDesktopEmbeddedBrowserAvailable()
const guiMeta = computed(() => ({
  levels: guiControlLevels,
  shortLabels: guiControlLevelShortLabels,
  labels: guiControlLevelLabels,
  descriptions: guiControlLevelDescriptions,
  profileModeLabels: getGuiBrowserProfileModeLabels(isDesktopEmbedded),
}))

const { sourceState } = useWorkbench()
const isStalled = computed(() =>
  (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled',
)
const effectiveReadOnly = computed(() => Boolean(props.readOnly || dshWorkbenchView.value || isStalled.value))
const readOnlyBannerText = computed(() =>
  isStalled.value
    ? '工作台处于停滞态（stalled），禁止修改助手的 GUI 控制档位、白名单或清理档案。'
    : 'DSH 入口不可修改助手的 GUI 控制档位与白名单，请回到本机桌面或本机浏览器调整。',
)
const assistantProfiles = shallowRef<GuiIsolatedProfileSummary[]>([])
const activeProfileLeaseMap = shallowRef<Map<string, GuiLeaseHolderSummary>>(new Map())
const clearingProfileKey = shallowRef<string | null>(null)

async function loadAssistantProfiles() {
  try {
    const st = await getCuaRuntimeStatus(false)
    assistantProfiles.value = st.isolatedProfiles.filter(p => p.assistantId === props.bot.id)
    const map = new Map<string, GuiLeaseHolderSummary>()
    for (const lease of st.activeLeases) {
      if (lease.leaseKind === 'isolated_named' && lease.profileKey) {
        map.set(lease.profileKey, lease)
      }
    }
    activeProfileLeaseMap.value = map
  } catch {
    assistantProfiles.value = []
  }
}

async function handleClearAssistantProfile(profileKey: string) {
  if (effectiveReadOnly.value || clearingProfileKey.value) return
  clearingProfileKey.value = profileKey
  error.value = ''
  notice.value = ''
  try {
    const res = await clearCuaIsolatedProfile(profileKey)
    await loadAssistantProfiles()
    notice.value = res.cleared ? '已清理该隔离档案登录态，下次访问将恢复未登录态。' : '未找到可清理的档案记录。'
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    clearingProfileKey.value = null
  }
}
const isRecommendedRole = computed(() => {
  const role = props.bot.settings.profile.toLowerCase()
  return role === 'test' || role === 'frontend' || role === 'spec'
})

const draft = ref<AssistantGuiControlConfig>(defaultAssistantGuiControl())
const newOrigin = shallowRef('')
const newAppId = shallowRef('')
const newAppLabel = shallowRef('')
const runningApps = shallowRef<GuiRunningApp[]>([])
const loadingApps = shallowRef(false)
const appsHint = shallowRef('')
const appSearch = shallowRef('')
const showHelperApps = shallowRef(false)
const busy = shallowRef(false)

const HELPER_APP_RE = /(?:^|[.\-_/\s])(?:ipchelper|helper|xpcservice|xpc|daemon|agent|updater|installer|launcher|uninstaller|crashpad|loginitem|quicklook)(?:$|[.\-_/\s])/i
const TEAM_PREFIX_RE = /^[A-Z0-9]{10}\./

function isHelperApp(app: GuiRunningApp): boolean {
  return TEAM_PREFIX_RE.test(app.appId)
    || HELPER_APP_RE.test(app.appId)
    || HELPER_APP_RE.test(app.name)
}

const normalizedRunningApps = computed<GuiRunningApp[]>(() => {
  const deduped = new Map<string, GuiRunningApp>()
  for (const item of runningApps.value) {
    const key = item.appId.trim().toLowerCase()
    if (!key) continue
    const existing = deduped.get(key)
    if (!existing) {
      deduped.set(key, item)
      continue
    }
    const existingWindows = existing.windowCount ?? 0
    const itemWindows = item.windowCount ?? 0
    const existingRunning = (existing.pid ?? 0) > 0
    const itemRunning = (item.pid ?? 0) > 0
    deduped.set(key, {
      appId: existing.appId,
      name: existing.name && existing.name.toLowerCase() !== key ? existing.name : (item.name || existing.name),
      pid:
        itemWindows > existingWindows || (itemRunning && !existingRunning)
          ? (item.pid && item.pid > 0 ? item.pid : existing.pid)
          : (existing.pid && existing.pid > 0 ? existing.pid : item.pid),
      windowCount:
        existing.windowCount === undefined && item.windowCount === undefined
          ? undefined
          : Math.max(existingWindows, itemWindows),
    })
  }
  return Array.from(deduped.values()).sort((a, b) => {
    const aWindowed = (a.windowCount ?? 0) > 0 ? 1 : 0
    const bWindowed = (b.windowCount ?? 0) > 0 ? 1 : 0
    if (aWindowed !== bWindowed) return bWindowed - aWindowed
    const aRunning = (a.pid ?? 0) > 0 ? 1 : 0
    const bRunning = (b.pid ?? 0) > 0 ? 1 : 0
    if (aRunning !== bRunning) return bRunning - aRunning
    const nameCmp = (a.name || a.appId).localeCompare(b.name || b.appId, 'zh-CN', {
      numeric: true,
      sensitivity: 'base',
    })
    return nameCmp !== 0 ? nameCmp : a.appId.localeCompare(b.appId)
  })
})

const helperAppCount = computed(() =>
  normalizedRunningApps.value.filter(isHelperApp).length,
)

const appSearchTokens = computed(() =>
  appSearch.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),
)

const visibleRunningApps = computed(() => {
  const tokens = appSearchTokens.value
  if (tokens.length) {
    return normalizedRunningApps.value.filter(app => {
      const haystack = `${app.name} ${app.appId}`.toLocaleLowerCase()
      return tokens.every(token => haystack.includes(token))
    })
  }
  return showHelperApps.value
    ? normalizedRunningApps.value
    : normalizedRunningApps.value.filter(app => !isHelperApp(app))
})

const duplicateVisibleNames = computed(() => {
  const counts = new Map<string, number>()
  for (const app of visibleRunningApps.value) {
    const label = (app.name || app.appId).trim().toLocaleLowerCase()
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const dupes = new Set<string>()
  for (const [label, count] of counts) {
    if (count > 1) dupes.add(label)
  }
  return dupes
})

const addedNativeAppIds = computed(() =>
  new Set(draft.value.allowedNativeApps.map(item => item.appId.toLowerCase())),
)

function isNativeAppAdded(appId: string): boolean {
  return addedNativeAppIds.value.has(appId.toLowerCase())
}

function toggleNativeApp(app: GuiRunningApp) {
  if (isNativeAppAdded(app.appId)) {
    const lower = app.appId.toLowerCase()
    draft.value.allowedNativeApps = draft.value.allowedNativeApps.filter(a => a.appId.toLowerCase() !== lower)
    error.value = ''
    return
  }
  addNativeApp({ appId: app.appId, label: app.name })
}

function runningAppTooltip(app: GuiRunningApp): string {
  const parts = [app.name || app.appId]
  if (app.appId && app.appId !== app.name) parts.push(`Bundle ID: ${app.appId}`)
  if ((app.windowCount ?? 0) > 0) parts.push(`运行中 · ${app.windowCount} 个窗口`)
  else if ((app.pid ?? 0) > 0) parts.push('运行中')
  return parts.join(' | ')
}
const error = shallowRef('')
const notice = shallowRef('')

function syncFromConfig(clearMessages = false) {
  const src = props.configuration?.options.guiControl ?? defaultAssistantGuiControl()
  draft.value = {
    maxLevel: src.maxLevel,
    defaultLevel: src.defaultLevel,
    allowedOrigins: [...src.allowedOrigins],
    allowProjectPrototypePreview: Boolean(src.allowProjectPrototypePreview),
    allowedNativeApps: src.allowedNativeApps.map(a => ({ ...a })),
    allowAttachChrome: Boolean(src.allowAttachChrome || src.browserProfileMode === 'attach_chrome'),
    browserProfileMode: src.browserProfileMode ?? 'isolated_named',
    browserProfileName: src.browserProfileName ?? 'default',
  }
  if (clearMessages) {
    error.value = ''
    notice.value = ''
    newOrigin.value = ''
    newAppId.value = ''
    newAppLabel.value = ''
  }
}

watch(
  [() => props.bot.id, () => props.configuration?.options.revision],
  ([botId], [prevBotId]) => {
    syncFromConfig(botId !== prevBotId)
    void loadAssistantProfiles()
  },
  { immediate: true },
)

const dirty = computed(() => {
  const saved = props.configuration?.options.guiControl ?? defaultAssistantGuiControl()
  return JSON.stringify({
    maxLevel: draft.value.maxLevel,
    defaultLevel: draft.value.defaultLevel,
    allowedOrigins: draft.value.allowedOrigins,
    allowProjectPrototypePreview: draft.value.allowProjectPrototypePreview,
    allowedNativeApps: draft.value.allowedNativeApps,
    allowAttachChrome: Boolean(draft.value.allowAttachChrome || draft.value.browserProfileMode === 'attach_chrome'),
    browserProfileMode: draft.value.browserProfileMode ?? 'isolated_named',
    browserProfileName: (draft.value.browserProfileMode ?? 'isolated_named') === 'isolated_named' ? (draft.value.browserProfileName?.trim() || 'default') : undefined,
  }) !== JSON.stringify({
    maxLevel: saved.maxLevel,
    defaultLevel: saved.defaultLevel,
    allowedOrigins: saved.allowedOrigins,
    allowProjectPrototypePreview: saved.allowProjectPrototypePreview,
    allowedNativeApps: saved.allowedNativeApps,
    allowAttachChrome: Boolean(saved.allowAttachChrome || saved.browserProfileMode === 'attach_chrome'),
    browserProfileMode: saved.browserProfileMode ?? 'isolated_named',
    browserProfileName: (saved.browserProfileMode ?? 'isolated_named') === 'isolated_named' ? (saved.browserProfileName?.trim() || 'default') : undefined,
  })
})

const showRecommendation = computed(() =>
  isRecommendedRole.value && (props.configuration?.options.guiControl?.maxLevel ?? 'G0') === 'G0' && draft.value.maxLevel === 'G0',
)

function applyRecommendedG2Draft() {
  if (effectiveReadOnly.value) return
  draft.value = {
    maxLevel: 'G2',
    defaultLevel: 'G2',
    allowedOrigins: ['http://localhost:*', 'http://127.0.0.1:*'],
    allowProjectPrototypePreview: true,
    allowedNativeApps: [],
    allowAttachChrome: false,
    browserProfileMode: 'isolated_named',
    browserProfileName: 'default',
  }
  error.value = ''
  notice.value = '已填入 G2 隔离持久化浏览器推荐草稿（默认 isolated_named 跨轮保留登录态，原生应用白名单留空），核对后请点击「保存」。'
}

function updateBrowserProfileMode(next: GuiBrowserProfileMode) {
  draft.value.browserProfileMode = next
  if (next === 'attach_chrome') {
    draft.value.allowAttachChrome = true
  } else if (next === 'isolated_named' && !draft.value.browserProfileName?.trim()) {
    draft.value.browserProfileName = 'default'
  }
  error.value = ''
}

function updateAllowAttachChrome(allowed: boolean) {
  draft.value.allowAttachChrome = allowed
  if (!allowed && draft.value.browserProfileMode === 'attach_chrome') {
    draft.value.browserProfileMode = 'isolated_named'
    draft.value.browserProfileName = draft.value.browserProfileName?.trim() || 'default'
  }
  error.value = ''
}

function updateMaxLevel(next: BotGuiControlLevel) {
  draft.value.maxLevel = next
  if (guiControlLevelRank(draft.value.defaultLevel) > guiControlLevelRank(next)) {
    draft.value.defaultLevel = next
  }
  error.value = ''
}

function addOrigin() {
  const val = newOrigin.value.trim()
  if (!val) return
  if (!draft.value.allowedOrigins.includes(val)) {
    draft.value.allowedOrigins = [...draft.value.allowedOrigins, val]
  }
  newOrigin.value = ''
  error.value = ''
}

function removeOrigin(origin: string) {
  draft.value.allowedOrigins = draft.value.allowedOrigins.filter(item => item !== origin)
}

function addNativeApp(entry?: GuiNativeAppAllowEntry) {
  const appId = (entry?.appId ?? newAppId.value).trim()
  const label = (entry?.label ?? newAppLabel.value).trim()
  if (!appId) return
  if (!draft.value.allowedNativeApps.some(a => a.appId.toLowerCase() === appId.toLowerCase())) {
    draft.value.allowedNativeApps = [...draft.value.allowedNativeApps, { appId, ...(label ? { label } : {}) }]
  }
  if (!entry) {
    newAppId.value = ''
    newAppLabel.value = ''
  }
  error.value = ''
}

function removeNativeApp(appId: string) {
  draft.value.allowedNativeApps = draft.value.allowedNativeApps.filter(a => a.appId !== appId)
}

async function fetchRunningApps() {
  loadingApps.value = true
  appsHint.value = ''
  try {
    const res = await listCuaRunningApps()
    runningApps.value = res.apps
    if (!res.available) {
      appsHint.value = res.error || 'cua-driver 未就绪，可直接在下方手工填入应用 Bundle ID。'
    } else if (!res.apps.length) {
      appsHint.value = '当前无可选非黑名单运行中应用（系统敏感应用、个人浏览器与当前宿主已自动剔除）。'
    }
  } catch (cause) {
    appsHint.value = errorMessage(cause)
  } finally {
    loadingApps.value = false
  }
}

async function save() {
  if (effectiveReadOnly.value || busy.value || !props.configuration) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await updateBotOptions(props.bot.id, props.configuration.options.revision, {
      action: 'guiControl',
      guiControl: {
        maxLevel: draft.value.maxLevel,
        defaultLevel: draft.value.defaultLevel,
        allowedOrigins: draft.value.allowedOrigins,
        allowProjectPrototypePreview: draft.value.allowProjectPrototypePreview,
        allowedNativeApps: draft.value.allowedNativeApps,
        allowAttachChrome: Boolean(draft.value.allowAttachChrome || draft.value.browserProfileMode === 'attach_chrome'),
        browserProfileMode: draft.value.browserProfileMode,
        ...(draft.value.browserProfileMode === 'isolated_named'
          ? { browserProfileName: draft.value.browserProfileName?.trim() || 'default' }
          : {}),
      },
    })
    notice.value = '已保存桌面与浏览器控制配置。'
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-3.5 text-sm">
    <Alert v-if="effectiveReadOnly" role="status" class="text-xs">
      {{ readOnlyBannerText }}
    </Alert>

    <div v-if="showRecommendation && !effectiveReadOnly" class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
      <div class="flex items-center gap-1.5 text-xs font-medium">
        <span>推荐开启 G2 隔离浏览器验收</span>
        <HelpTip
          text="预填 G2 隔离持久化浏览器（isolated_named 跨轮保留登录态）、http://localhost:*、http://127.0.0.1:* 及绑定工程静态原型预览，原生应用白名单留空（零桌面窗口暴露）。"
          label="查看推荐草稿说明"
        />
      </div>
      <Button type="button" size="sm" variant="outline" @click="applyRecommendedG2Draft">一键填入推荐草稿</Button>
    </div>

    <div class="space-y-2">
      <div class="flex items-center gap-1.5">
        <Label class="text-xs font-medium">助手权限上限</Label>
        <HelpTip
          title="档位层级（G0 ⊂ G1 ⊂ G2 ⊂ G3）"
          text="与工程文件权限完全正交；此处维护的单套白名单既是新会话默认全选集，也是会话不可超越的上限集。"
          label="查看助手权限上限说明"
        />
      </div>
      <RadioGroup
        :model-value="draft.maxLevel"
        :disabled="effectiveReadOnly || busy"
        class="grid grid-cols-1 gap-2 sm:grid-cols-2"
        @update:model-value="updateMaxLevel($event as BotGuiControlLevel)"
      >
        <Label
          v-for="lvl in guiMeta.levels"
          :key="lvl"
          :for="`bot-gui-max-${lvl}`"
          class="flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-2 cursor-pointer transition-colors"
          :class="draft.maxLevel === lvl
            ? 'border-primary/60 bg-primary/5 text-foreground'
            : 'border-border hover:bg-accent/50'"
        >
          <span class="flex min-w-0 items-center gap-2">
            <RadioGroupItem :id="`bot-gui-max-${lvl}`" :value="lvl" class="shrink-0" />
            <span class="truncate text-xs font-medium">{{ guiMeta.shortLabels[lvl] }}</span>
          </span>
          <HelpTip
            :title="guiMeta.labels[lvl]"
            :text="guiMeta.descriptions[lvl]"
            :label="`查看 ${lvl} 说明`"
          />
        </Label>
      </RadioGroup>
    </div>

    <div v-if="draft.maxLevel !== 'G0'" class="space-y-1.5">
      <div class="flex items-center gap-1.5">
        <Label for="bot-gui-default-level" class="text-xs font-medium">新会话默认档位</Label>
        <HelpTip text="新开会话默认采用此档位，不可高于上方助手权限上限。" label="查看默认档位说明" />
      </div>
      <Select
        :model-value="draft.defaultLevel"
        :disabled="effectiveReadOnly || busy"
        @update:model-value="draft.defaultLevel = $event as BotGuiControlLevel"
      >
        <SelectTrigger id="bot-gui-default-level" class="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="lvl in guiMeta.levels.filter(l => guiControlLevelRank(l) <= guiControlLevelRank(draft.maxLevel))"
            :key="lvl"
            :value="lvl"
          >
            {{ guiMeta.labels[lvl] }}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>

    <div v-if="draft.maxLevel === 'G2' || draft.maxLevel === 'G3'" class="rounded-md border border-border p-3 space-y-2.5">
      <div class="flex items-center gap-1.5 font-medium text-xs">
        <span>浏览器 Origin 白名单</span>
        <HelpTip
          text="用于 G2/G3 隔离浏览器访问控制；支持精确 Origin 及本机回环通配端口（如 http://localhost:*）。"
          label="查看 Origin 白名单说明"
        />
      </div>
      <div class="flex flex-wrap gap-1.5">
        <Badge v-for="origin in draft.allowedOrigins" :key="origin" variant="outline" class="gap-1.5">
          <code>{{ origin }}</code>
          <button
            v-if="!effectiveReadOnly"
            type="button"
            class="text-muted-foreground hover:text-foreground"
            aria-label="移除 Origin"
            @click="removeOrigin(origin)"
          >
            ×
          </button>
        </Badge>
        <span v-if="!draft.allowedOrigins.length" class="muted text-xs">尚未添加 Origin。</span>
      </div>
      <div v-if="!effectiveReadOnly" class="flex gap-2">
        <Input
          v-model="newOrigin"
          placeholder="如 http://localhost:* 或 https://staging.example.com"
          spellcheck="false"
          @keydown.enter.prevent="addOrigin"
        />
        <Button type="button" variant="outline" size="sm" @click="addOrigin">添加</Button>
      </div>
      <div class="flex items-center gap-2 pt-0.5">
        <Checkbox
          id="bot-gui-proto-preview"
          :model-value="draft.allowProjectPrototypePreview"
          :disabled="effectiveReadOnly || busy"
          @update:model-value="draft.allowProjectPrototypePreview = $event === true"
        />
        <Label for="bot-gui-proto-preview" class="text-xs font-normal cursor-pointer">
          允许绑定工程本地原型预览
        </Label>
        <HelpTip
          text="经工作台受控本机回环 HTTP 独立临时端口预览当前绑定工程有效工作区内的本地原型，禁止原生 file://。"
          label="查看本地原型预览说明"
        />
      </div>
      <div class="border-t border-border pt-2.5 space-y-2">
        <div class="flex items-center gap-1.5 font-medium text-xs">
          <span>浏览器连接模式与登录态复用</span>
          <HelpTip
            title="连接模式与零静默回退"
            text="按所选模式连接受控浏览器；若目标模式不可用将明确报错，绝不静默回退至无状态临时浏览器。"
            label="查看连接模式说明"
          />
        </div>
        <div class="flex items-center gap-2">
          <Checkbox
            id="bot-gui-allow-chrome"
            :model-value="Boolean(draft.allowAttachChrome)"
            :disabled="effectiveReadOnly || busy"
            @update:model-value="updateAllowAttachChrome($event === true)"
          />
          <Label for="bot-gui-allow-chrome" class="text-xs font-normal cursor-pointer">
            允许会话选用「附着本机 Chrome」
          </Label>
          <HelpTip
            title="附着本机 Chrome 安全约束"
            :items="[
              '仅访问白名单或空白新标签页，不读取其他个人标签',
              '轮次结束或急停仅断开附着，绝不关闭个人 Chrome',
              '全工作台独占，同时仅允许 1 个轮次附着运行',
            ]"
            label="查看附着本机 Chrome 安全约束"
          />
        </div>
        <RadioGroup
          :model-value="draft.browserProfileMode ?? 'isolated_named'"
          :disabled="effectiveReadOnly || busy"
          class="space-y-1.5"
          @update:model-value="updateBrowserProfileMode($event as GuiBrowserProfileMode)"
        >
          <Label
            for="bot-gui-profile-named"
            class="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 cursor-pointer transition-colors"
            :class="(draft.browserProfileMode ?? 'isolated_named') === 'isolated_named' ? 'border-primary/60 bg-primary/5' : 'border-border hover:bg-accent/50'"
          >
            <span class="flex min-w-0 items-center gap-2">
              <RadioGroupItem id="bot-gui-profile-named" value="isolated_named" class="shrink-0" />
              <span class="truncate text-xs font-medium">{{ guiMeta.profileModeLabels.isolated_named }}</span>
            </span>
            <HelpTip
              text="按「助手 + 绑定项目/独立作用域」动态隔离命名，跨轮保留登录态且互不串流，不触碰个人浏览器。"
              label="查看隔离持久化档案说明"
            />
          </Label>
          <Label
            for="bot-gui-profile-new"
            class="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 cursor-pointer transition-colors"
            :class="(draft.browserProfileMode ?? 'isolated_named') === 'isolated_new' ? 'border-primary/60 bg-primary/5' : 'border-border hover:bg-accent/50'"
          >
            <span class="flex min-w-0 items-center gap-2">
              <RadioGroupItem id="bot-gui-profile-new" value="isolated_new" class="shrink-0" />
              <span class="truncate text-xs font-medium">{{ guiMeta.profileModeLabels.isolated_new }}</span>
            </span>
            <HelpTip
              text="每轮启动空白临时无痕分区，轮末自动释放登录态，适合首登与清缓存验证；若需跨轮保持登录态请切回持久化档案。"
              label="查看每次全新隔离说明"
            />
          </Label>
          <Label
            for="bot-gui-profile-chrome"
            class="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 transition-colors"
            :class="[
              draft.allowAttachChrome ? 'cursor-pointer hover:bg-accent/50' : 'opacity-60 cursor-not-allowed',
              draft.browserProfileMode === 'attach_chrome' ? 'border-primary/60 bg-primary/5' : 'border-border',
            ]"
          >
            <span class="flex min-w-0 items-center gap-2">
              <RadioGroupItem
                id="bot-gui-profile-chrome"
                value="attach_chrome"
                :disabled="!draft.allowAttachChrome"
                class="shrink-0"
              />
              <span class="truncate text-xs font-medium">{{ guiMeta.profileModeLabels.attach_chrome }}</span>
            </span>
            <HelpTip
              text="复用本机已登录标签态；Chrome 未运行或附着失败时明确报错，绝不静默回退无状态浏览器。"
              label="查看附着本机 Chrome 说明"
            />
          </Label>
        </RadioGroup>
        <div v-if="draft.browserProfileMode === 'isolated_named'" class="flex items-center gap-2">
          <Label for="bot-gui-profile-slot" class="text-xs shrink-0">逻辑档案槽位</Label>
          <HelpTip text="同一助手与项目下，不同槽位名相互隔离登录态；一般保持 default 即可。" label="查看档案槽位说明" />
          <Input
            id="bot-gui-profile-slot"
            v-model="draft.browserProfileName"
            placeholder="default"
            :disabled="effectiveReadOnly || busy"
            spellcheck="false"
            class="h-8 text-xs max-w-[180px]"
          />
        </div>
        <div v-if="assistantProfiles.length" class="space-y-1.5 pt-1 border-t border-border/60">
          <div class="text-[11px] font-medium text-muted-foreground">本助手已创建的持久化隔离档案</div>
          <div
            v-for="prof in assistantProfiles"
            :key="prof.profileKey"
            class="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 px-2 py-1 text-xs"
          >
            <span class="min-w-0 truncate">
              <code>{{ prof.profileName }}</code>
              <span class="text-muted-foreground"> · {{ prof.scopeId }}</span>
              <span v-if="activeProfileLeaseMap.has(prof.profileKey)" class="text-amber-700 dark:text-amber-300">
                · 占用中（{{ activeProfileLeaseMap.get(prof.profileKey)?.conversationTitle || '在途轮次' }}）
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              :disabled="effectiveReadOnly || busy || clearingProfileKey === prof.profileKey || activeProfileLeaseMap.has(prof.profileKey)"
              @click="handleClearAssistantProfile(prof.profileKey)"
            >
              {{ clearingProfileKey === prof.profileKey ? '清理中…' : activeProfileLeaseMap.has(prof.profileKey) ? '占用中' : '清理登录态' }}
            </Button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="draft.maxLevel !== 'G0'" class="rounded-md border border-border p-3 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="flex items-center gap-1.5 font-medium text-xs">
          <span>原生应用白名单</span>
          <HelpTip
            :text="draft.maxLevel === 'G2' ? 'G2 档位可留空，实现零桌面窗口暴露。' : 'G1/G3 档位须至少登记 1 项原生应用白名单。'"
            label="查看原生应用白名单说明"
          />
        </span>
        <Button
          v-if="!effectiveReadOnly"
          type="button"
          variant="outline"
          size="sm"
          :disabled="loadingApps"
          @click="fetchRunningApps"
        >
          {{ loadingApps ? '读取中…' : '读取运行中应用' }}
        </Button>
      </div>
      <p v-if="appsHint" class="muted text-xs m-0">{{ appsHint }}</p>
      <div v-if="normalizedRunningApps.length && !effectiveReadOnly" class="space-y-2">
        <div class="flex flex-wrap items-center gap-2">
          <div class="relative min-w-[180px] flex-1">
            <Search
              :size="13"
              class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              v-model="appSearch"
              type="text"
              role="searchbox"
              aria-label="搜索运行中应用"
              placeholder="搜索应用名称或 Bundle ID…"
              class="h-8 pl-8 pr-7 text-xs"
              spellcheck="false"
            />
            <button
              v-if="appSearch"
              type="button"
              class="absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="清除搜索"
              @click="appSearch = ''"
            >
              <X :size="12" aria-hidden="true" />
            </button>
          </div>
          <div class="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span>{{ visibleRunningApps.length }} / {{ normalizedRunningApps.length }}</span>
            <button
              v-if="helperAppCount > 0 && !appSearch.trim()"
              type="button"
              class="cursor-pointer underline underline-offset-2 hover:text-foreground"
              @click="showHelperApps = !showHelperApps"
            >
              {{ showHelperApps ? '隐藏辅助进程' : `显示辅助进程 (${helperAppCount})` }}
            </button>
          </div>
        </div>
        <div class="max-h-56 overflow-y-auto rounded-md border border-border/70 bg-muted/20 p-2">
          <div v-if="visibleRunningApps.length" class="flex flex-wrap gap-1.5">
            <button
              v-for="app in visibleRunningApps"
              :key="app.appId"
              type="button"
              :title="runningAppTooltip(app)"
              :aria-pressed="isNativeAppAdded(app.appId)"
              class="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors"
              :class="isNativeAppAdded(app.appId)
                ? 'border-primary/45 bg-primary/10 text-primary hover:bg-primary/15'
                : 'border-border/80 bg-background text-foreground hover:border-foreground/25 hover:bg-accent'"
              @click="toggleNativeApp(app)"
            >
              <Check v-if="isNativeAppAdded(app.appId)" :size="12" class="shrink-0" aria-hidden="true" />
              <span v-else class="shrink-0 text-muted-foreground" aria-hidden="true">+</span>
              <span
                v-if="(app.windowCount ?? 0) > 0 || (app.pid ?? 0) > 0"
                class="size-1.5 shrink-0 rounded-full bg-emerald-500"
                aria-hidden="true"
              />
              <span class="truncate">{{ app.name || app.appId }}</span>
              <span
                v-if="duplicateVisibleNames.has((app.name || app.appId).trim().toLocaleLowerCase()) && app.appId !== app.name"
                class="max-w-[160px] truncate text-[10px] text-muted-foreground"
              >
                ({{ app.appId }})
              </span>
            </button>
          </div>
          <div v-else class="flex items-center justify-between gap-2 px-1 py-2 text-xs text-muted-foreground">
            <span>{{ appSearch.trim() ? `没有匹配「${appSearch.trim()}」的应用` : '当前仅检测到辅助进程，可点击上方显示辅助进程' }}</span>
            <button
              v-if="appSearch.trim()"
              type="button"
              class="shrink-0 cursor-pointer underline underline-offset-2 hover:text-foreground"
              @click="appSearch = ''"
            >
              清除搜索
            </button>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <Badge v-for="app in draft.allowedNativeApps" :key="app.appId" variant="outline" class="gap-1.5">
          <span>{{ app.label ? `${app.label} (${app.appId})` : app.appId }}</span>
          <button
            v-if="!effectiveReadOnly"
            type="button"
            class="text-muted-foreground hover:text-foreground"
            aria-label="移除应用"
            @click="removeNativeApp(app.appId)"
          >
            ×
          </button>
        </Badge>
        <span v-if="!draft.allowedNativeApps.length" class="muted text-xs">当前为空（零原生窗口暴露）。</span>
      </div>
      <div v-if="!effectiveReadOnly" class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Input v-model="newAppId" placeholder="应用标识（如 com.apple.calculator）" spellcheck="false" />
        <Input v-model="newAppLabel" placeholder="显示名称（可选）" />
        <Button type="button" variant="outline" size="sm" @click="addNativeApp()">添加</Button>
      </div>
    </div>

    <Alert v-if="error" variant="destructive" class="text-xs" role="alert">{{ error }}</Alert>
    <Alert v-else-if="notice" class="text-xs" role="status">{{ notice }}</Alert>

    <div v-if="!effectiveReadOnly" class="flex justify-end gap-2">
      <Button type="button" variant="outline" size="sm" :disabled="!dirty || busy" @click="syncFromConfig(true)">重置</Button>
      <Button type="button" size="sm" :disabled="!dirty || busy" @click="save">
        {{ busy ? '保存中…' : '保存桌面控制设置' }}
      </Button>
    </div>
  </div>
</template>
