<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { Archive, Check, FolderGit2, HardDrive } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { ApiError, errorMessage } from '@/services/workbench'
import { getJob, previewBackup, restoreBackup, terminalJob } from '@/services/workbench-platform'
import { getMemoryUpgrade, type MemoryUpgrade } from '@/services/workbench-bots'
import type { BackupMapping, BackupPreview, JobRecord } from '@/services/workbench-platform'

const upgrade = shallowRef<MemoryUpgrade>()
onMounted(async () => {
  try {
    const result = await getMemoryUpgrade()
    if (!disposed && result.status === 'completed') upgrade.value = result
  } catch (cause) {
    if (!disposed && !(cause instanceof ApiError && [403, 404, 501].includes(cause.status))) showError(cause)
  }
})

function inspectUpgrade() {
  if (!upgrade.value) return
  reset(true)
  targetPath.value = ''
  archivePath.value = upgrade.value.archivePath
  void inspect()
}

const archivePath = shallowRef('')
const targetPath = shallowRef('')
const preview = shallowRef<BackupPreview>()
const mappings = ref<BackupMapping[]>([])
const action = shallowRef<'archive' | 'check' | 'restore' | 'read'>()
const error = shallowRef('')
const field = shallowRef('')
const job = shallowRef<JobRecord>()
const uncertain = shallowRef(false)
let disposed = false
let timer: number | undefined
const desktopSettings = (window as Window & { __YSS_DESKTOP_SETTINGS_URL__?: string }).__YSS_DESKTOP_SETTINGS_URL__
const running = computed(() => !!job.value && !terminalJob(job.value.status))
const directory = computed(() => {
  const result = job.value?.result as { dataDir?: string } | null
  return job.value?.status === 'completed' ? result?.dataDir : undefined
})
const command = computed(() => directory.value
  ? "yss workbench --data-dir '" + directory.value.replaceAll("'", /^[a-z]:|^\\\\/i.test(directory.value) ? "''" : "'\\''") + "'"
  : '')
const fieldId = (name: string) => name.startsWith('mappings.') ? 'restore-map-' + name.slice(9) : name === 'targetPath' ? 'restore-target' : 'restore-archive'

function reset(clearMappings = false) {
  preview.value = undefined
  if (clearMappings) mappings.value = []
  error.value = ''
  field.value = ''
  job.value = undefined
  uncertain.value = false
}
function uncheck() {
  if (preview.value) preview.value = { ...preview.value, checked: null }
  error.value = ''
  field.value = ''
  job.value = undefined
  uncertain.value = false
}
function focus(id: string) {
  void nextTick(() => document.getElementById(id)?.focus())
}
function showError(cause: unknown) {
  error.value = errorMessage(cause)
  const name = cause instanceof ApiError ? cause.context.field : undefined
  field.value = typeof name === 'string' ? name : ''
  if (field.value) focus(fieldId(field.value))
}
function activate(kind: typeof action.value) {
  action.value = kind
  error.value = ''
  field.value = ''
}
function checkInput() {
  return { archiveDigest: preview.value?.archiveDigest ?? '', targetPath: targetPath.value, mappings: mappings.value.map(item => ({ ...item })) }
}
async function inspect() {
  if (action.value || running.value) return
  activate('archive')
  try {
    const result = await previewBackup(archivePath.value)
    if (upgrade.value?.archivePath === archivePath.value && result.archiveDigest !== upgrade.value.archiveDigest)
      throw new Error('记忆升级备份已变化，请先核对归档来源。')
    const previous = new Map(mappings.value.map(mapping => [mapping.projectId, mapping]))
    mappings.value = result.projects.map(p => ({
      projectId: p.id,
      rootPath: previous.get(p.id)?.rootPath ?? p.suggestedRoot ?? '',
      verified: false
    }))
    preview.value = result
  } catch (cause) {
    if (preview.value) preview.value = { ...preview.value, checked: null }
    showError(cause)
  } finally {
    action.value = undefined
  }
}
async function check() {
  if (action.value || running.value || !preview.value) return
  activate('check')
  preview.value = { ...preview.value, checked: null }
  try {
    preview.value = await previewBackup(archivePath.value, checkInput())
  } catch (cause) {
    showError(cause)
  } finally {
    action.value = undefined
  }
}
async function readResult() {
  if (!job.value || disposed) return
  try {
    const id = job.value.id
    const result = await getJob(id)
    if (disposed || job.value?.id !== id) return
    job.value = result
    if (running.value) timer = window.setTimeout(() => void readResult(), 750)
    else if (result.status === 'completed') focus('restore-finished')
    else {
      if (preview.value) preview.value = { ...preview.value, checked: null }
      error.value = result.error?.message ?? '恢复未完成，可重新核对目录。'
      const affected = result.error?.path
      if (affected === 'archivePath' || affected === 'targetPath' || affected?.startsWith('mappings.')) {
        field.value = affected
        focus(fieldId(affected))
      }
    }
  } catch (cause) {
    if (!disposed) error.value = errorMessage(cause)
  }
}
async function restore() {
  if (action.value || running.value || !preview.value?.checked) return
  activate('restore')
  try {
    job.value = await restoreBackup(archivePath.value, checkInput(), preview.value.checked.digest)
    uncertain.value = false
    void readResult()
  } catch (cause) {
    uncertain.value = cause instanceof ApiError && cause.context.uncertain === true
    showError(cause)
    if (!uncertain.value && preview.value) preview.value = { ...preview.value, checked: null }
  } finally {
    action.value = undefined
  }
}
async function copyCommand() {
  try {
    await navigator.clipboard.writeText(command.value)
  } catch {
    error.value = '无法复制，请选择下方命令文本。'
  }
}
onUnmounted(() => {
  disposed = true
  window.clearTimeout(timer)
})
</script>

<template>
  <div class="form-stack restore-form">
    <section v-if="upgrade" class="grid gap-2 text-sm" aria-label="最近一次记忆升级">
      <h3>记忆升级 · {{ new Date(upgrade.migratedAt).toLocaleString() }}</h3>
      <p>已迁移 {{ upgrade.migratedCount }} 条个人记忆，仍有 {{ upgrade.pendingCount }} 条待确认。可在助手设置中审核。</p>
      <code class="break-all text-xs">{{ upgrade.archivePath }}</code>
      <p class="muted">仅还原到独立空目录。还原内容截至备份时点，此后新增的记录保留在当前库，不会自动合并。</p>
      <Button class="justify-self-start" variant="outline" :disabled="!!action || running || uncertain" @click="inspectUpgrade">预检升级备份</Button>
    </section>
    <form class="form-stack" aria-label="预检归档" @submit.prevent="inspect">
      <div class="restore-title"><Archive aria-hidden="true" /><div><h3>备份归档</h3><p class="muted">选择来自原工作台的一致备份。</p></div></div>
      <fieldset class="plain-fieldset form-stack" :disabled="!!action || !!running || uncertain">
        <Field>
          <FieldLabel for="restore-archive">归档绝对路径</FieldLabel>
          <div class="restore-row">
            <Input id="restore-archive" v-model="archivePath" required spellcheck="false" :aria-invalid="field === 'archivePath' || undefined" :aria-describedby="field === 'archivePath' ? 'restore-error' : undefined" @update:model-value="reset()" />
            <Button type="submit" :variant="preview ? 'outline' : 'default'"><LoadingIndicator :active="action === 'archive'" />{{ preview ? '重新预检' : '预检归档' }}</Button>
          </div>
        </Field>
      </fieldset>
    </form>
    <p v-if="preview" class="muted" role="status">
      {{ preview.sourcePlatform || '旧归档' }} {{ preview.sourceVersion }} · {{ preview.createdAt }} · {{ preview.projects.length }} 个工程 · {{ preview.specCount }} 份 Spec · {{ preview.lifecycleCounts.goals }} 版目标 · {{ preview.lifecycleCounts.reports }} 条阶段报告 · {{ preview.lifecycleCounts.decisions }} 条生命周期决定 · {{ preview.confirmationCount }} 条内容确认
    </p>
    <form v-if="preview && !directory" class="form-stack" aria-label="核对恢复目录" @submit.prevent="check">
      <fieldset class="plain-fieldset form-stack" :disabled="!!action || !!running || uncertain">
        <div class="restore-title"><FolderGit2 aria-hidden="true" /><div><h3>工程目录映射</h3><p class="muted">逐项核对归档工程的本机检出。</p></div></div>
        <div v-for="(project, index) in preview.projects" :key="project.id" class="restore-project">
          <div class="restore-source">
            <strong>{{ project.name }}</strong>
            <span>{{ project.repository?.identity ?? '仓库身份未记录' }}{{ project.repository?.subpath ? ' · ' + project.repository.subpath : '' }}</span>
            <code>{{ project.sourceRoot }}</code>
            <code v-if="project.commit">{{ project.commit }}</code>
          </div>
          <Field v-if="mappings[index]" :data-invalid="field === 'mappings.' + project.id">
            <FieldLabel :for="'restore-map-' + project.id">{{ project.name }} 的本机目录</FieldLabel>
            <Input :id="'restore-map-' + project.id" v-model="mappings[index].rootPath" required spellcheck="false"
              :aria-invalid="field === 'mappings.' + project.id || undefined" :aria-describedby="field === 'mappings.' + project.id ? 'restore-error' : undefined"
              @update:model-value="mappings[index].verified = false; uncheck()" />
            <FieldDescription v-if="preview.checked?.projects.find(item => item.projectId === project.id)?.versionDiffers">
              本机检出与归档版本不同，打开后按当前资料重新核验证据。
              <code v-if="preview.checked?.projects.find(item => item.projectId === project.id)?.commit" class="block">
                本机 {{ preview.checked?.projects.find(item => item.projectId === project.id)?.commit }}
              </code>
            </FieldDescription>
            <template v-if="!project.repository">
              <FieldDescription v-if="project.specPaths.length">主 Spec 位置 · {{ project.specPaths.join('、') }}</FieldDescription>
              <div class="restore-row">
                <Checkbox :id="'restore-verify-' + project.id" v-model="mappings[index].verified" @update:model-value="uncheck" />
                <label :for="'restore-verify-' + project.id">我已核对工程及主 Spec 所在位置</label>
              </div>
            </template>
          </Field>
        </div>
        <div class="restore-title"><HardDrive aria-hidden="true" /><div><h3>恢复目标</h3><p class="muted">使用 Git 工作树和登记工程之外的新目录或空目录。</p></div></div>
        <Field>
          <FieldLabel for="restore-target">新的数据目录</FieldLabel>
          <Input id="restore-target" v-model="targetPath" required spellcheck="false" :aria-invalid="field === 'targetPath' || undefined"
            :aria-describedby="field === 'targetPath' ? 'restore-error' : 'restore-target-help'" @update:model-value="uncheck" />
          <FieldDescription id="restore-target-help">当前数据目录可继续使用。新工作台将保留归档中的原 Spec、目标及确认历史。</FieldDescription>
        </Field>
      </fieldset>
      <div class="form-actions">
        <Button type="button" variant="ghost" :disabled="!!action || !!running || uncertain" @click="reset(true); focus('restore-archive')">取消本次恢复</Button>
        <Button type="submit" variant="outline" :disabled="!!action || !!running || uncertain"><LoadingIndicator :active="action === 'check'" />核对目录</Button>
        <Button v-if="preview.checked" type="button" :disabled="!!action || !!running" @click="restore">
          <LoadingIndicator :active="action === 'restore'" />{{ uncertain ? '核对本次恢复' : '校验并恢复' }}
        </Button>
      </div>
    </form>
    <Alert v-if="error" id="restore-error" role="alert" variant="destructive" class="notice error">{{ error }}</Alert>
    <div v-if="job" class="restore-row" role="status">
      <span v-if="running">正在恢复到新数据目录</span>
      <RouterLink :to="'/jobs/' + job.id" class="text-link">查看执行结果</RouterLink>
      <Button v-if="running && error" type="button" size="sm" variant="outline" @click="readResult">重新读取结果</Button>
    </div>
    <Alert v-if="directory" v-workbench-arrival="job?.id" class="form-stack" role="status">
      <h3 id="restore-finished" tabindex="-1" class="restore-title"><Check aria-hidden="true" />恢复完成</h3>
      <code>{{ directory }}</code>
      <div class="restore-row">
        <Button v-if="desktopSettings" as-child variant="outline"><a :href="desktopSettings">打开桌面设置选择恢复目录</a></Button>
        <Button type="button" variant="outline" @click="copyCommand">复制打开命令</Button>
      </div>
      <code>{{ command }}</code>
    </Alert>
  </div>
</template>

<style scoped>
.restore-title, .restore-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.restore-title svg { width: 17px; height: 17px; }
.restore-title h3 { margin: 0; color: var(--yss-colors-text-title); font-weight: 630; }
.restore-title p { margin: 0; }
.restore-row > input { flex: 1 1 230px; min-width: 0; }
.restore-project { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.6fr); gap: 12px; border-top: 1px solid var(--yss-colors-border); padding-top: 12px; overflow-wrap: anywhere; }
.restore-source { display: grid; align-content: start; gap: 4px; }
.restore-source span, .restore-source code { color: var(--brand-color-text-secondary); }
.restore-form code { overflow-wrap: anywhere; }
@media (max-width: 650px) { .restore-project { grid-template-columns: minmax(0, 1fr); } }
</style>
