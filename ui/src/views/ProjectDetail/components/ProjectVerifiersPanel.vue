<script setup lang="ts">
import { onUnmounted, ref, shallowRef, watch } from 'vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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

interface EditableVerifier {
  id: string
  name: string
  enabled: boolean
  commandText: string
  defaultTimeoutSeconds: number
  expectedArtifactPathsText: string
  readOnlyCacheDirsText: string
  filter?: VerifierSpecInput['filter']
  extraEnv?: Record<string, string>
}

const capability = shallowRef<VerifierCapabilityResult>()
const version = shallowRef(0)
const rows = ref<EditableVerifier[]>([])
const loading = shallowRef(false)
const saving = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
let abortCtrl: AbortController | undefined

function toEditable(spec: StoredVerifierSpec): EditableVerifier {
  return {
    id: spec.id,
    name: spec.name,
    enabled: spec.enabled,
    commandText: spec.command.join('\n'),
    defaultTimeoutSeconds: Math.round(spec.defaultTimeoutMs / 1000),
    expectedArtifactPathsText: spec.expectedArtifactPaths.join('\n'),
    readOnlyCacheDirsText: spec.readOnlyCacheDirs.join('\n'),
    filter: spec.filter,
    extraEnv: spec.extraEnv,
  }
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
    const [cap, cfg] = await Promise.all([
      getVerifierCapability(refreshCap, ctrl.signal),
      getProjectVerifiers(props.projectId, ctrl.signal),
    ])
    if (ctrl.signal.aborted) return
    capability.value = cap
    version.value = cfg.version
    rows.value = cfg.items.map(toEditable)
  } catch (cause) {
    if (!ctrl.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (abortCtrl === ctrl) loading.value = false
  }
}

function addRow() {
  rows.value.push({
    id: `verifier-${rows.value.length + 1}`,
    name: '单元测试',
    enabled: true,
    commandText: '/usr/bin/env\nnode\n--test',
    defaultTimeoutSeconds: 120,
    expectedArtifactPathsText: '',
    readOnlyCacheDirsText: '',
  })
}

function removeRow(index: number) {
  rows.value.splice(index, 1)
}

async function save() {
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const items: VerifierSpecInput[] = rows.value.map(row => ({
      id: row.id.trim(),
      name: row.name.trim(),
      enabled: row.enabled,
      command: splitLines(row.commandText),
      ...(row.filter ? { filter: row.filter } : {}),
      ...(row.extraEnv ? { extraEnv: row.extraEnv } : {}),
      expectedArtifactPaths: splitLines(row.expectedArtifactPathsText),
      readOnlyCacheDirs: splitLines(row.readOnlyCacheDirsText),
      defaultTimeoutMs: Math.max(1_000, Math.min(30 * 60 * 1000, Math.round(row.defaultTimeoutSeconds * 1000))),
    }))
    const saved = await saveProjectVerifiers(props.projectId, version.value, items)
    version.value = saved.version
    rows.value = saved.items.map(toEditable)
    notice.value = `已保存 ${saved.items.length} 项预登记受控验证器（版本 v${saved.version}）。`
  } catch (cause) {
    error.value = errorMessage(cause)
    await load()
  } finally {
    saving.value = false
  }
}

watch(
  [() => props.projectId, () => props.active],
  ([, isActive]) => {
    if (isActive) void load()
  },
  { immediate: true },
)

onUnmounted(() => abortCtrl?.abort())
</script>

<template>
  <section class="panel space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 class="text-base font-semibold">受控验证器（Scoped Verifier）</h3>
        <p class="text-sm text-muted-foreground">
          仅接受参数化命令（每行一个 argv 参数，不经 Shell 解释）。执行时自动隔离宿主凭据与出站网络，并检测回滚业务源码副作用。
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load(true)">
          重新探测沙箱能力
        </Button>
        <Button type="button" variant="outline" size="sm" :disabled="saving" @click="addRow">
          新增验证项
        </Button>
      </div>
    </div>

    <Alert v-if="capability" :variant="capability.ready ? 'default' : 'destructive'">
      <AlertDescription class="flex flex-wrap items-center gap-2 text-current">
        <Badge :variant="capability.ready ? 'secondary' : 'destructive'">
          {{ capability.ready ? '沙箱隔离已就绪' : 'Fail-Closed 未就绪' }}
        </Badge>
        <span>{{ capability.platform }}/{{ capability.arch }}</span>
        <span v-if="capability.reason">· {{ capability.reason }}</span>
        <span v-else>· 支持 macOS Seatbelt 无网络/无凭据验证与原子回滚</span>
      </AlertDescription>
    </Alert>

    <Alert v-if="error" variant="destructive">
      <AlertDescription class="text-current">{{ error }}</AlertDescription>
    </Alert>
    <p v-if="notice" class="text-sm text-muted-foreground" role="status">{{ notice }}</p>

    <div v-if="!rows.length && !loading" class="rounded-md border p-4 text-sm text-muted-foreground">
      当前工程尚未登记受控验证项。签发有界自驱 Mandate 至少需要 1 项启用的受控验证项。
    </div>

    <form v-if="rows.length || version > 0" class="space-y-4" @submit.prevent="save">
      <article v-for="(row, index) in rows" :key="index" class="space-y-3 rounded-md border p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <strong class="text-sm">验证项 #{{ index + 1 }}</strong>
          <div class="flex items-center gap-3">
            <label class="flex items-center gap-1.5 text-sm">
              <input v-model="row.enabled" type="checkbox" /> 启用
            </label>
            <Button type="button" variant="ghost" size="sm" @click="removeRow(index)">移除</Button>
          </div>
        </div>
        <div class="grid gap-3 md:grid-cols-3">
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
          <span>命令参数向量（每行一个参数，首行为可执行文件）</span>
          <textarea v-model="row.commandText" rows="3" required class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
        </label>
        <div class="grid gap-3 md:grid-cols-2">
          <label class="grid gap-1 text-sm">
            <span>允许产出的构建产物路径（可选，每行一个相对路径）</span>
            <textarea v-model="row.expectedArtifactPathsText" rows="2" placeholder="例如 target/ 或 dist/" class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
          </label>
          <label class="grid gap-1 text-sm">
            <span>只读依赖缓存目录（可选，每行一个绝对路径，禁止宿主敏感目录）</span>
            <textarea v-model="row.readOnlyCacheDirsText" rows="2" placeholder="例如 /Users/.../.m2/repository" class="rounded border bg-background px-2.5 py-1.5 font-mono text-xs" />
          </label>
        </div>
      </article>

      <div class="flex items-center gap-3">
        <Button type="submit" :disabled="saving || loading">
          {{ saving ? '保存中…' : '保存工程受控验证项' }}
        </Button>
        <span class="text-xs text-muted-foreground">当前配置版本 v{{ version }}</span>
      </div>
    </form>
  </section>
</template>
