<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowLeft, Plus, RefreshCw, ShieldCheck } from '@lucide/vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { errorMessage } from '@/services/workbench'
import {
  getProjectVerifiers,
  getVerifierCapability,
  saveProjectVerifiers,
  type StoredVerifierSpec,
  type VerifierCapabilityResult,
  type VerifierSpecInput,
} from '@/services/workbench-autonomy'

const props = defineProps<{
  projectId: string
  active: boolean
}>()

const router = useRouter()
const origin = window.history.state
const fromBoard = computed(() => origin?.boardVerifierProject === props.projectId && Number.isInteger(origin?.position))
const needsAcceptance = computed(() => fromBoard.value && origin.boardNeedsAcceptance === true)
function returnToBoard() {
  const position = window.history.state?.position
  if (fromBoard.value && Number.isInteger(position) && position >= origin.position)
    router.go(origin.position - position - 1)
}
const filterModeOptions: SingleSelectOption[] = [
  { value: 'none', label: '运行全部' },
  { value: 'file', label: '指定测试文件' },
  { value: 'pattern', label: '按名称筛选' },
]
const filterSeparatorOptions: SingleSelectOption[] = [
  { value: 'none', label: 'none' },
  { value: '--', label: '--' },
]

interface EditableVerifier {
  id: string
  name: string
  enabled: boolean
  reportsAcceptance: boolean
  commandText: string
  defaultTimeoutSeconds: number
  expectedArtifactPathsText: string
  readOnlyCacheDirsText: string
  filterMode: 'none' | 'file' | 'pattern'
  filterPrefixArgsText: string
  filterSeparator: 'none' | '--'
  filterAllowedDirsText: string
  filterAllowedExtensionsText: string
  filterFlag: string
  filterMaxLength: number
  extraEnvText: string
}

const capability = shallowRef<VerifierCapabilityResult>()
const version = shallowRef(0)
const rows = ref<EditableVerifier[]>([])
const baseline = shallowRef('[]')
const dirty = computed(() => JSON.stringify(rows.value) !== baseline.value)
const accepted = computed(() => rows.value.filter(row => row.enabled && row.reportsAcceptance).length)
const returnAfterSave = computed(() => fromBoard.value &&
  (needsAcceptance.value ? accepted.value > 0 : rows.value.some(r=>r.enabled)))
let disposed = false
const loaded = shallowRef(false)
const loading = shallowRef(false)
const saving = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
let abortCtrl: AbortController | undefined

function toEditable(spec: StoredVerifierSpec): EditableVerifier {
  const filter = spec.filter
  return {
    id: spec.id,
    name: spec.name,
    enabled: spec.enabled,
    reportsAcceptance: !!spec.reportsAcceptance,
    commandText: spec.command.join('\n'),
    defaultTimeoutSeconds: Math.round(spec.defaultTimeoutMs / 1000),
    expectedArtifactPathsText: spec.expectedArtifactPaths.join('\n'),
    readOnlyCacheDirsText: spec.readOnlyCacheDirs.join('\n'),
    filterMode: filter?.mode ?? 'none',
    filterPrefixArgsText: filter?.mode === 'file' ? (filter.prefixArgs ?? []).join('\n') : '',
    filterSeparator: filter?.mode === 'file' ? (filter.separator ?? 'none') : 'none',
    filterAllowedDirsText: filter?.mode === 'file' ? (filter.allowedDirs ?? []).join('\n') : '',
    filterAllowedExtensionsText: filter?.mode === 'file' ? (filter.allowedExtensions ?? []).join('\n') : '',
    filterFlag: filter?.mode === 'pattern' ? filter.flag : '-k',
    filterMaxLength: filter?.mode === 'pattern' ? (filter.maxLength ?? 128) : 128,
    extraEnvText: Object.entries(spec.extraEnv ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'),
  }
}

function parseExtraEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
    const idx = line.indexOf('=')
    if (idx <= 0) {
      throw new Error('请按 KEY=VALUE 填写环境变量，每行一个。')
    }
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`环境变量键名非法：${key}`)
    }
    out[key] = val
  }
  return out
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

async function load(refreshCap = false) {
  abortCtrl?.abort()
  const ctrl = new AbortController()
  abortCtrl = ctrl
  loading.value = true
  error.value = ''
  try {
    // A capability check must never reload or discard unsaved command edits.
    if (refreshCap && loaded.value) {
      const cap = await getVerifierCapability(true, ctrl.signal)
      if (!ctrl.signal.aborted) capability.value = cap
      return
    }
    const [cap, cfg] = await Promise.all([
      getVerifierCapability(refreshCap, ctrl.signal),
      getProjectVerifiers(props.projectId, ctrl.signal),
    ])
    if (ctrl.signal.aborted) return
    capability.value = cap
    version.value = cfg.version
    rows.value = cfg.items.map(toEditable)
    baseline.value = JSON.stringify(rows.value)
    loaded.value = true
  } catch (cause) {
    if (!ctrl.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (abortCtrl === ctrl) loading.value = false
  }
}

function addRow() {
  let suffix = rows.value.length + 1
  while (rows.value.some(row => row.id === 'verifier-' + suffix)) suffix++
  rows.value.push({
    id: `verifier-${suffix}`,
    name: needsAcceptance.value ? '逐条验收' : '单元测试',
    enabled: true,
    reportsAcceptance: false,
    commandText: needsAcceptance.value ? '' : '/usr/bin/env\nnode\n--test',
    defaultTimeoutSeconds: 120,
    expectedArtifactPathsText: '',
    readOnlyCacheDirsText: '',
    filterMode: 'none',
    filterPrefixArgsText: '',
    filterSeparator: 'none',
    filterAllowedDirsText: '',
    filterAllowedExtensionsText: '',
    filterFlag: '-k',
    filterMaxLength: 128,
    extraEnvText: '',
  })
}

function removeRow(index: number) {
  rows.value.splice(index, 1)
}

async function save() {
  if (saving.value || !loaded.value || loading.value) return
  const project = props.projectId
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const items: VerifierSpecInput[] = rows.value.map((row) => {
      let filter: VerifierSpecInput['filter'] = { mode: 'none' }
      if (row.filterMode === 'file') {
        filter = {
          mode: 'file',
          prefixArgs: splitLines(row.filterPrefixArgsText),
          separator: row.filterSeparator,
          allowedDirs: splitLines(row.filterAllowedDirsText),
          allowedExtensions: splitLines(row.filterAllowedExtensionsText),
        }
      } else if (row.filterMode === 'pattern') {
        filter = {
          mode: 'pattern',
          flag: row.filterFlag.trim() || '-k',
          maxLength: Math.max(8, Math.min(256, Math.round(row.filterMaxLength || 128))),
        }
      }
      return {
        id: row.id.trim(),
        name: row.name.trim(),
        enabled: row.enabled,
        ...(row.reportsAcceptance && { reportsAcceptance: true }),
        command: splitLines(row.commandText),
        filter,
        extraEnv: parseExtraEnv(row.extraEnvText),
        expectedArtifactPaths: splitLines(row.expectedArtifactPathsText),
        readOnlyCacheDirs: splitLines(row.readOnlyCacheDirsText),
        defaultTimeoutMs: Math.max(1_000, Math.min(30 * 60 * 1000, Math.round(row.defaultTimeoutSeconds * 1000))),
      }
    })
    const saved = await saveProjectVerifiers(project, version.value, items)
    if (project !== props.projectId) return
    version.value = saved.version
    rows.value = saved.items.map(toEditable)
    baseline.value = JSON.stringify(rows.value)
    notice.value = `已保存 ${saved.items.length} 项 · v${saved.version}`
    if (!disposed && returnAfterSave.value && props.active)
      returnToBoard()
  } catch (cause) {
    if (project === props.projectId) error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

watch(
  [() => props.projectId, () => props.active],
  ([id, isActive], [previous]) => {
    if (id !== previous) {
      abortCtrl?.abort()
      rows.value = []
      baseline.value = '[]'
      version.value = 0
      capability.value = undefined
      loaded.value = false
      notice.value = error.value = ''
    }
    if (isActive && !dirty.value && !saving.value) void load()
  },
  { immediate: true },
)

onUnmounted(() => { disposed = true; abortCtrl?.abort() })
</script>

<template>
  <section class="panel platform-actions @container space-y-3 p-4">
    <div class="flex flex-wrap items-center gap-2">
      <Button v-if="fromBoard" type="button" variant="ghost" size="sm" :disabled="saving" @click="returnToBoard">
        <ArrowLeft/>{{dirty?'放弃更改并返回':'返回验收'}}
      </Button>
      <h3 class="grow text-base font-semibold">{{needsAcceptance?'逐条验收':'受控验证器'}}</h3>
      <Button type="button" size="sm" :disabled="saving || loading || !loaded" @click="addRow">
        <Plus/>新增验证项
      </Button>
    </div>

    <Alert
      class="flex-row flex-wrap items-center justify-between gap-2 px-3 py-2"
      :variant="capability && !capability.ready ? 'destructive' : 'default'"
    >
      <AlertDescription v-if="capability" class="flex min-w-0 flex-auto basis-96 flex-wrap items-center gap-2 text-current">
        <Badge :variant="capability.ready ? 'secondary' : 'destructive'">
          <ShieldCheck v-if="capability.ready" />{{ capability.ready ? '隔离环境就绪' : '隔离环境未就绪' }}
        </Badge>
        <span v-if="!capability.ready">{{ capability.reason || '暂不能执行验证' }}</span>
        <span v-else class="text-muted-foreground">无外网 · 隔离宿主凭据</span>
        <details class="text-muted-foreground">
          <summary class="cursor-pointer">环境详情</summary>
          {{ capability.platform }}/{{ capability.arch }} {{ capability.reason }}
        </details>
      </AlertDescription>
      <Button type="button" variant="outline" size="sm" :disabled="loading || saving" @click="load(true)">
        <RefreshCw :class="{'animate-spin motion-reduce:animate-none':loading}" />{{ loading?'检测中…':'重新检测' }}
      </Button>
    </Alert>

    <Alert v-if="error" variant="destructive">
      <AlertDescription class="text-current">{{ error }}</AlertDescription>
    </Alert>
    <p v-if="notice && !dirty" class="text-sm text-muted-foreground" role="status">{{ notice }}</p>

    <div v-if="loaded && !rows.length" class="text-sm text-muted-foreground">
      {{needsAcceptance?'请添加能按验收条件返回实测结果的命令。':'本工程暂无验证项。'}}
    </div>

    <form v-if="rows.length || version > 0" class="space-y-4" @submit.prevent="save">
      <fieldset v-for="(row, index) in rows" :key="index" :disabled="loading || saving" class="min-w-0 space-y-3 rounded-md border p-3 wrap-anywhere [&_input]:min-w-0 [&_textarea]:min-w-0">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <strong class="text-sm">验证项 {{ index + 1 }} <Badge v-if="row.reportsAcceptance" variant="secondary">逐条实测</Badge></strong>
          <div class="flex items-center gap-3">
            <label class="flex items-center gap-1.5 text-sm">
              <input v-model="row.enabled" type="checkbox" /> 启用
            </label>
            <Button type="button" variant="ghost" size="sm" @click="removeRow(index)">移除</Button>
          </div>
        </div>
        <div class="grid gap-3 @2xl:grid-cols-3">
          <label class="grid gap-1 text-sm">
            <span>唯一标识（ID）</span>
            <input v-model="row.id" required pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}" class="rounded border bg-background px-2.5 py-1.5" />
          </label>
          <label class="grid gap-1 text-sm">
            <span>显示名称</span>
            <input v-model="row.name" required maxlength="128" class="rounded border bg-background px-2.5 py-1.5" />
          </label>
          <label class="grid gap-1 text-sm">
            <span>单次超时（秒）</span>
            <input v-model.number="row.defaultTimeoutSeconds" type="number" min="1" max="1800" required class="rounded border bg-background px-2.5 py-1.5" />
          </label>
        </div>
        <label class="grid gap-1 text-sm">
          <span>执行命令 <small class="text-muted-foreground">首行可执行文件，每行一个参数，不经 Shell</small></span>
          <textarea v-model="row.commandText" rows="3" required placeholder="填写工程已提供的验证命令" class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
        </label>
        <label class="flex flex-wrap items-center gap-2 text-sm">
          <input v-model="row.reportsAcceptance" type="checkbox" /> 上报逐项实测
          <span class="text-xs text-muted-foreground">仅适用于实测后输出 YSS_ACCEPTANCE 的命令</span>
        </label>
        <details class="space-y-3 text-sm" :open="!!(row.readOnlyCacheDirsText || row.extraEnvText || row.filterMode!=='none' || row.expectedArtifactPathsText)">
          <summary class="cursor-pointer text-muted-foreground">高级设置 · 产物、缓存、筛选与环境变量</summary>
        <div class="grid gap-3 @3xl:grid-cols-2">
          <label class="grid gap-1 text-sm">
            <span>允许产出的构建产物路径（可选，每行一个相对路径）</span>
            <textarea v-model="row.expectedArtifactPathsText" rows="2" placeholder="例如 target/ 或 dist/" class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
          </label>
          <label class="grid gap-1 text-sm">
            <span>只读依赖缓存目录（可选，每行一个绝对路径，禁止宿主敏感目录）</span>
            <textarea v-model="row.readOnlyCacheDirsText" rows="2" placeholder="例如 /Users/.../.m2/repository" class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
          </label>
        </div>
        <div class="grid gap-3 @3xl:grid-cols-2">
          <div class="@container space-y-2 rounded border p-2.5 text-sm">
            <div class="grid gap-1">
              <span>测试范围</span>
              <SingleSelect
                :model-value="row.filterMode"
                :options="filterModeOptions"
                size="sm"
                aria-label="结构化目标筛选策略"
                class="w-full"
                @update:model-value="value => { row.filterMode = (value === 'file' || value === 'pattern' ? value : 'none') }"
              />
            </div>
            <template v-if="row.filterMode === 'file'">
              <div class="grid gap-2 @sm:grid-cols-2">
                <label class="grid gap-1 text-xs">
                  <span>前缀参数（每行一个，如 --testNamePattern 前导参数）</span>
                  <textarea v-model="row.filterPrefixArgsText" rows="2" class="rounded border bg-background px-2 py-1 font-mono" />
                </label>
                <div class="grid gap-1 text-xs">
                  <span>参数分隔符</span>
                  <SingleSelect
                    :model-value="row.filterSeparator"
                    :options="filterSeparatorOptions"
                    size="sm"
                    aria-label="参数分隔符"
                    class="w-full"
                    @update:model-value="value => { row.filterSeparator = value === '--' ? '--' : 'none' }"
                  />
                </div>
                <label class="grid gap-1 text-xs">
                  <span>允许目录前缀（每行一个相对路径）</span>
                  <textarea v-model="row.filterAllowedDirsText" rows="2" placeholder="test/" class="rounded border bg-background px-2 py-1 font-mono" />
                </label>
                <label class="grid gap-1 text-xs">
                  <span>允许文件后缀（每行一个，如 .test.ts）</span>
                  <textarea v-model="row.filterAllowedExtensionsText" rows="2" placeholder=".test.ts" class="rounded border bg-background px-2 py-1 font-mono" />
                </label>
              </div>
            </template>
            <template v-else-if="row.filterMode === 'pattern'">
              <div class="grid gap-2 @sm:grid-cols-2">
                <label class="grid gap-1 text-xs">
                  <span>筛选参数 Flag（如 -Dtest= 或 -k）</span>
                  <input v-model="row.filterFlag" required maxlength="64" class="rounded border bg-background px-2 py-1 font-mono" />
                </label>
                <label class="grid gap-1 text-xs">
                  <span>Pattern 最大长度</span>
                  <input v-model.number="row.filterMaxLength" type="number" min="8" max="256" class="rounded border bg-background px-2 py-1" />
                </label>
              </div>
            </template>
          </div>
          <label class="grid gap-1 text-sm">
            <span>非敏感额外环境变量（可选，每行 KEY=VALUE，禁止 TOKEN/SECRET/KEY/HOME/PATH）</span>
            <textarea v-model="row.extraEnvText" rows="4" placeholder="MAVEN_OPTS=-DskipTests=false" class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
          </label>
        </div>
        </details>
      </fieldset>

      <div class="flex flex-wrap items-center gap-3">
        <Button type="submit" :disabled="saving || loading || !dirty">
          {{ saving ? '保存中…' : returnAfterSave ? '保存并返回验收' : '保存设置' }}
        </Button>
        <span v-if="needsAcceptance && !accepted" class="text-xs text-muted-foreground">验收需要启用一项支持逐项实测的命令</span>
        <span v-else class="text-xs text-muted-foreground">仅保存配置，不运行命令 · v{{ version }}</span>
      </div>
    </form>
  </section>
</template>
