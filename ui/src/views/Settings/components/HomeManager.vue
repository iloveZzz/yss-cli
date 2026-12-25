<script setup lang="ts">
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { Card } from '@/components/ui/card'
import { Alert } from '@/components/ui/alert'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { reactive, shallowRef, computed, nextTick, ref, useId, watch } from 'vue'
import { createReusableTemplate } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { Badge } from '@/components/ui/badge'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Separator } from '@/components/ui/separator'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { homeName, useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { ApiError, dshWorkbenchView, errorFeedback, type ErrorFeedback } from '@/services/workbench'
import {
  importHome,
  bindHome,
  type HomeImport,
  type HomeRow
} from '@/services/workbench-engineering'
const { catalog, refreshCatalog } = useWorkbenchCatalog()
const route = useRoute()
const router = useRouter()
const { homes, loading, error: loadError, refreshHomes: load, selectHome, activeHome, selectedHomeId, removeRegistration } = useWorkbenchHomes()
const homeEntries = computed(() => homes.value ?? [])
const activeEntries = computed(() => activeHome.value?.rows.map(row => ({
  row, binding: activeHome.value?.bindings?.find(binding => binding.entryId === row.id)
})) ?? [])
const preview = shallowRef<HomeImport>()
const manualRows = shallowRef('')
const manualEntries = ref<HomeRow[]>([])
const formId = useId()
const [DefineHomeForm, HomeForm] = createReusableTemplate()
const sourceFingerprint = shallowRef('')
const root = shallowRef('')
const sourcePath = shallowRef('')
const editor = shallowRef<'import' | 'binding'>()
const homeCollapsed = shallowRef(false)
const importOpen = computed(() => editor.value === 'import')
const bindingOpen = computed(() => editor.value === 'binding')
const managedHome = shallowRef<HomeImport>()
const sourceOpen = shallowRef(true)
const previewHeading = shallowRef<HTMLHeadingElement>()
const mapping = reactive<Record<string, string>>({})
const bindings = reactive<Record<string, string>>({})
const error = shallowRef<ErrorFeedback>()
const action = shallowRef<'inspect' | 'review' | 'bind' | 'remove'>()
const busy = computed(() => !!action.value)
const removal = shallowRef<HomeImport>()
const removalError = shallowRef<ErrorFeedback>()
const removalChanged = computed(() => {
  const target = removal.value
  return !!target && !homeEntries.value.some(home => home.id === target.id && home.removalRevision === target.removalRevision)
})
const notice = shallowRef('')
const requestedHome = computed(() => typeof route.query.home === 'string' ? route.query.home : '')
const wikiReturn = computed(() => {
  const value = route.query.wikiReturn
  if (typeof value !== 'string' || !(value.startsWith('/projects/homes/') || value.startsWith('/wiki/projects/'))) return undefined
  const target = router.resolve(value)
  return target.name === 'project-wiki' ||
    (target.name === 'home-wiki' && target.params.homeId === requestedHome.value) ? target.fullPath : undefined
})
const returnProject = computed(() => {
  const value = route.query.projectReturn
  if (typeof value !== 'string') return
  const target = router.resolve(value.startsWith('/projects/') ? value : '/projects/' + encodeURIComponent(value))
  if (!target.meta.projectDetail || !catalog.value?.projects.some(p => p.id === target.params.projectId)) return
  return { path: target.path, query: { section: target.query.section, activity: target.query.activity } }
})
const agentReturn = computed(() => {
  const value = route.query.agentReturn
  if (typeof value !== 'string' || !/^\/(bots|specs)(?:[/?#]|$)/.test(value)) return
  return router.resolve(value).fullPath
})
const sourceKey = computed(() =>
  JSON.stringify({ root: root.value, sourcePath: sourcePath.value, mapping })
)
const sourceCurrent = computed(
  () => !!preview.value && !preview.value.stale && sourceFingerprint.value === sourceKey.value
)
const sourceReadError = computed(() => {
  const issue = preview.value?.sourceError
  return issue ? errorFeedback(new ApiError(issue.message, 0, issue.context)) : undefined
})
const columns = [
  { key: 'id', label: '工程标识列' },
  { key: 'responsibility', label: '职责列' },
  { key: 'git', label: 'Git列' },
  { key: 'documents', label: '资料入口列' },
  { key: 'relations', label: '关系列' },
  { key: 'hints', label: '定位提示列' },
  { key: 'access', label: '托管与权限列' }
]
const projectRoots = computed(
  () =>
    catalog.value?.projects.map((project) => ({
      name: project.name,
      root: project.rootPath
    })) ?? []
)
defineExpose({ refreshing: computed(() => loading.value || busy.value), refresh: load })
// A deep link may arrive while another window has changed the cached bindings.
let openedHome = ''
watch(requestedHome, () => {
  if (route.path !== '/settings' || route.query.section !== 'homes') return
  openedHome = ''
  if (bindingOpen.value) dismissEditor()
  void load()
}, { immediate: true })
watch([requestedHome, homeEntries, busy, loading, loadError], ([id, entries, pending, reading, failure]) => {
  if (!id || id === openedHome || pending || reading || failure || editor.value) return
  const selected = entries.find(entry => entry.id === id)
  if (selected) {
    openedHome = id
    edit(selected)
  }
}, { immediate: true })
async function previewImport(imported: HomeImport) {
  const previous = preview.value
  await load()
  const current = homeEntries.value.find(home => home.id === imported.id)
  if (loading.value || loadError.value || !current?.removalRevision || current.importedAt !== imported.importedAt ||
      current.sourceDigest !== imported.sourceDigest) {
    sourceFingerprint.value = ''
    throw new Error('无法核对最新的 Home 登记，请重新读取地图。')
  }
  // Keep local edits only for the same registration and unchanged saved paths.
  for (const row of current.rows) {
    const saved = current.bindings?.find(item => item.entryId === row.id)?.rootPath ?? ''
    const prior = previous?.bindings?.find(item => item.entryId === row.id)?.rootPath ?? ''
    if (previous?.id !== current.id || saved !== prior || !previous.rows.some(item => item.id === row.id))
      bindings[row.id] = saved
  }
  preview.value = { ...imported, removalRevision: current.removalRevision, bindings: current.bindings }
  setEntries(imported)
}
async function inspect(event: SubmitEvent) {
  if (busy.value) return
  const sourceForm = event.currentTarget as HTMLFormElement
  const initialFocus = document.activeElement
  action.value = 'inspect'
  error.value = undefined
  notice.value = ''
  sourceFingerprint.value = ''
  const fingerprint = sourceKey.value
  try {
    const imported = await importHome(
      root.value,
      sourcePath.value,
      Object.fromEntries(Object.entries(mapping).filter(([, value]) => value.trim()))
    )
    await previewImport(imported)
    sourceFingerprint.value = fingerprint
    const moveFocus = sourceForm.contains(initialFocus) &&
      (document.activeElement === document.body || sourceForm.contains(document.activeElement))
    sourceOpen.value = false
    if (moveFocus) await nextTick(() => previewHeading.value?.focus())
  } catch (cause) {
    error.value = errorFeedback(cause)
  } finally {
    action.value = undefined
  }
}
function edit(home: HomeImport, event?: MouseEvent) {
  if (busy.value || loading.value || loadError.value) return
  if (event?.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
  error.value = undefined
  notice.value = ''
  managedHome.value = home
  preview.value = home
  setEntries(home)
  root.value = home.root
  sourcePath.value = home.sourcePath
  sourceFingerprint.value = sourceKey.value
  sourceOpen.value = !!home.stale
  for (const row of home.rows)
    bindings[row.id] = home.bindings?.find((item) => item.entryId === row.id)?.rootPath ?? ''
  editor.value = 'binding'
}
function setEntries(home: HomeImport) {
  manualEntries.value = structuredClone(home.rows)
  manualRows.value = JSON.stringify(home.rows, null, 2)
}
function addEntry() {
  manualEntries.value.push({
    id: '',
    responsibility: '',
    git: '',
    documents: '',
    relations: '',
    hints: ''
  })
}
function applyJson() {
  error.value = undefined
  try {
    const rows: unknown = JSON.parse(manualRows.value)
    if (!Array.isArray(rows)) throw new Error('工程条目须为 JSON 数组。')
    if (
      !rows.every(
        (row) =>
          row &&
          typeof row === 'object' &&
          ['id', 'responsibility', 'git', 'documents', 'relations'].every(
            (key) => typeof row[key] === 'string'
          ) &&
          (row.hints === undefined || typeof row.hints === 'string') &&
          (row.readOnly === undefined || typeof row.readOnly === 'boolean')
      )
    )
      throw new Error(
        '每个条目需填写字符串类型的 id、responsibility、git、documents 和 relations。'
      )
    manualEntries.value = rows.map((row) => ({ ...row, hints: row.hints ?? '' }))
  } catch (cause) {
    error.value = errorFeedback(cause)
  }
}
function beginImport() {
  if (!importOpen.value) sourceOpen.value = !preview.value
  editor.value = importOpen.value ? undefined : 'import'
}
function focusImportTrigger() {
  document.getElementById(`${formId}-trigger`)?.focus()
}
function bindingFocusFallback() {
  return document.getElementById(`${formId}-manage-${managedHome.value?.id}`) ??
    document.getElementById(`${formId}-trigger`)
}
function askRemove(home: HomeImport, event: MouseEvent) {
  if (busy.value || !home.removalRevision) return
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
  removalError.value = undefined
  removal.value = home
}
function removalFocusFallback() {
  return document.getElementById(`${formId}-trigger`)
}
async function confirmRemove() {
  const target = removal.value
  if (!target?.removalRevision || removalChanged.value || busy.value) return
  action.value = 'remove'
  removalError.value = undefined
  try {
    await removeRegistration(target.id, target.removalRevision)
    if (preview.value?.id === target.id) {
      preview.value = undefined
      sourceFingerprint.value = ''
      sourceOpen.value = true
      editor.value = undefined
      error.value = undefined
    }
    if (managedHome.value?.id === target.id) managedHome.value = undefined
    if (requestedHome.value === target.id) {
      void router.replace({ query: { ...route.query, home: undefined, wikiReturn: undefined }, hash: route.hash })
    }
    notice.value = `已移除「${homeName(target)}」。可重新导入原地图恢复。`
    removal.value = undefined
  } catch (cause) {
    removalError.value = errorFeedback(cause)
    if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) await load()
  } finally {
    action.value = undefined
  }
}
function dismissEditor() {
  if (bindingOpen.value) {
    preview.value = undefined
    error.value = undefined
    notice.value = ''
  } else {
    void nextTick(focusImportTrigger)
  }
  editor.value = undefined
}
async function reviewRows() {
  if (!preview.value || busy.value) return
  if (!sourceCurrent.value) {
    sourceOpen.value = true
    return
  }
  action.value = 'review'
  error.value = undefined
  try {
    const imported = await importHome(
      preview.value.root,
      preview.value.sourcePath,
      undefined,
      manualEntries.value
    )
    await previewImport(imported)
    notice.value = '已保存人工核对的地图条目，可继续绑定工程。'
  } catch (cause) {
    error.value = errorFeedback(cause)
  } finally {
    action.value = undefined
  }
}
async function save() {
  if (!preview.value || busy.value) return
  if (!sourceCurrent.value) {
    sourceOpen.value = true
    return
  }
  if (!preview.value.removalRevision) {
    error.value = { message: '无法核对绑定版本，请重新读取地图。' }
    sourceOpen.value = true
    return
  }
  const initialFocus = document.activeElement
  const savingFromDialog = bindingOpen.value
  let reread = false
  action.value = 'bind'
  error.value = undefined
  try {
    await bindHome(
      preview.value.id,
      preview.value.sourceDigest,
      preview.value.rows
        .filter((row) => bindings[row.id]?.trim())
        .map((row) => ({ entryId: row.id, rootPath: bindings[row.id]!.trim() })),
      preview.value.removalRevision
    )
    notice.value = 'Home 工程绑定已保存。'
    await Promise.all([load(), refreshCatalog()])
    preview.value = undefined
    editor.value = undefined
  } catch (cause) {
    error.value = errorFeedback(cause)
    if (cause instanceof ApiError &&
      (cause.status === 409 || cause.context.reason === 'home_map_changed' || cause.context.reason === 'home_map_unreadable')) {
      sourceFingerprint.value = ''
      sourceOpen.value = true
      reread = true
    }
  } finally {
    action.value = undefined
    if (!editor.value && !savingFromDialog) await nextTick(focusImportTrigger)
    else if (reread && (document.activeElement === initialFocus || document.activeElement === document.body)) {
      await nextTick(() => document.getElementById(`${formId}-source`)?.focus())
    }
  }
}
</script>
<template>
  <Card class="block gap-0 py-0 shadow-none platform-section home-manager" role="region" aria-labelledby="home-heading">
    <div class="home-heading">
      <div class="home-heading-copy">
        <h2 id="home-heading">产品 Home</h2>
        <LoadingSkeleton
          v-if="loading && !homeEntries.length && !importOpen"
          class="home-heading-loading"
          variant="text"
          :rows="1"
          label="正在读取产品 Home"
        />
        <p v-else-if="homeEntries.length || importOpen" class="muted">沿用仓库地图，绑定本机工程目录。</p>
        <p v-else-if="!error && !loadError" class="muted">尚未导入仓库地图。</p>
      </div>
      <Button v-if="wikiReturn" as-child variant="ghost"><RouterLink :to="wikiReturn">返回知识库</RouterLink></Button>
      <Button v-else-if="returnProject" as-child variant="ghost">
        <RouterLink :to="returnProject">返回工程</RouterLink>
      </Button>
      <Button v-else-if="agentReturn" as-child variant="ghost"><RouterLink :to="agentReturn">返回来源页</RouterLink></Button>
      <QueryCollapseToggle v-if="homeEntries.length" v-model:collapsed="homeCollapsed" aria-controls="home-list"
        :count="homeEntries.length" label=" Home" />
      <Button
        :id="`${formId}-trigger`"
        type="button"
        variant="outline"
        :aria-expanded="importOpen"
        :aria-controls="formId"
        :disabled="busy"
        @click="beginImport"
        >{{ importOpen ? '收起导入' : '导入 Home 地图' }}</Button
      >
    </div>
    <Alert v-if="notice && !bindingOpen" role="status" class="notice">{{ notice }}</Alert>
    <WorkbenchErrorAlert v-if="error && !bindingOpen" :feedback="error" />
    <WorkbenchErrorAlert v-if="loadError" :feedback="loadError" />
    <DisclosurePanel v-if="homeEntries.length" id="home-list" :collapsed="homeCollapsed">
      <div class="home-list" :aria-busy="loading">
        <article v-for="home in homeEntries" :key="home.id" class="home-record">
          <div class="home-record-heading">
            <div class="home-identity">
              <strong>{{ homeName(home) }}</strong><span class="row-sub path-text">{{
                home.root
              }}</span>
            </div>
            <span class="muted home-count"
              >{{ home.bindings?.length ?? 0 }} / {{ home.rows.length }} 已绑定</span
            ><Badge variant="outline" :class="{ 'warning-text': home.stale || home.requiresReview }">{{
              home.sourceError ? '地图无法读取' : home.requiresReview ? '待核对' : home.stale ? '地图已变化' : '已读取'
            }}</Badge
            ><div class="home-record-actions">
              <Button type="button" size="sm" :variant="selectedHomeId === home.id ? 'secondary' : 'outline'"
                @click="selectHome(selectedHomeId === home.id ? '' : home.id)">
                {{ selectedHomeId === home.id ? '退出 Home' : '进入 Home' }}
              </Button>
              <Button as-child variant="ghost"><RouterLink :to="{ name: 'home-wiki', params: { homeId: home.id } }">知识库</RouterLink></Button>
              <Button :id="`${formId}-manage-${home.id}`" type="button" variant="ghost" aria-haspopup="dialog"
                :disabled="busy || loading || !!loadError" @click="edit(home, $event)">{{
                home.stale ? '重新核对' : '管理绑定'
              }}</Button>
              <Button v-if="home.removalRevision && !dshWorkbenchView" type="button" variant="ghost"
                class="home-remove" aria-haspopup="dialog" :aria-label="`移除 Home：${homeName(home)}`"
                :disabled="busy" @click="askRemove(home, $event)">移除</Button>
            </div>
          </div>
          <Collapsible v-if="selectedHomeId === home.id || home.bindings?.length" v-slot="{ open: membersOpen }">
            <CollapsibleTrigger>
              {{ membersOpen ? '收起' : '查看' }}{{ selectedHomeId === home.id ? '关联工程' : '已绑定工程' }}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div v-if="selectedHomeId === home.id" class="scroll-frame">
                <div v-scroll-edges.frame class="table-scroll home-member-list" tabindex="0"
                  role="region" aria-label="当前 Home 的关联工程">
                <Table>
                  <TableCaption class="sr-only">关联工程</TableCaption>
                  <TableHeader><TableRow>
                    <TableHead scope="col">工程</TableHead>
                    <TableHead scope="col">职责</TableHead>
                    <TableHead scope="col">本机检出</TableHead>
                    <TableHead scope="col">状态</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    <TableRow v-for="{ row, binding } in activeEntries" :key="row.id">
                      <TableHead scope="row">
                        <RouterLink v-if="binding?.projectId" :to="'/projects/' + binding.projectId">{{ row.id }}</RouterLink>
                        <template v-else>{{ row.id }}</template>
                        <span v-if="row.readOnly" class="row-sub">只读参考</span>
                      </TableHead>
                      <TableCell>{{ row.responsibility }}</TableCell>
                      <TableCell class="path-text">{{ binding?.rootPath || '—' }}</TableCell>
                      <TableCell>
                        {{ binding ? (binding.available === false ? '检出不可用' : binding.identityMismatch ? '检出身份不符' : home.stale ? '绑定待核对' : '已绑定') : '未绑定' }}
                        <Button v-if="!binding || binding.available === false || binding.identityMismatch" type="button" size="sm" variant="ghost"
                          :aria-label="'绑定 ' + row.id" aria-haspopup="dialog" :disabled="busy || loading || !!loadError" @click="edit(home, $event)">去绑定</Button>
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                </div>
              </div>
              <ul v-else class="binding-list">
                <li v-for="binding in home.bindings" :key="binding.entryId">
                  <RouterLink v-if="binding.projectId" :to="`/projects/${binding.projectId}`">{{
                    binding.entryId
                  }}</RouterLink><strong v-else>{{ binding.entryId }}</strong
                  ><span class="path-text">{{ binding.rootPath }}</span>
                </li>
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </article>
      </div>
    </DisclosurePanel>
    <DefineHomeForm>
      <Alert v-if="bindingOpen && notice" role="status" class="notice">{{ notice }}</Alert>
      <WorkbenchErrorAlert v-if="bindingOpen && error" :feedback="error" />
      <Collapsible class="source-step" v-model:open="sourceOpen" :unmount-on-hide="false">
        <CollapsibleTrigger :id="`${formId}-source`" :autofocus="bindingOpen && sourceOpen">{{
          preview ? `地图来源 · ${preview.sourcePath}` : '选择地图来源'
        }}</CollapsibleTrigger>
        <CollapsibleContent>
          <form class="form-stack" aria-label="导入 Home" @submit.prevent="inspect">
            <fieldset :disabled="busy" class="plain-fieldset form-stack">
              <legend class="sr-only">地图来源</legend>
              <div class="form-grid">
                <label
                  >Home 根目录（必填）<Input
                    v-model="root"
                    name="root"
                    required
                    spellcheck="false"
                    autocorrect="off"
                    autocapitalize="none"
                    placeholder="本机绝对路径" /></label
                ><label
                  >地图相对路径<Input
                    v-model="sourcePath"
                    name="sourcePath"
                    spellcheck="false"
                    autocorrect="off"
                    autocapitalize="none"
                    placeholder="REPOSITORIES.md 或已有 README"
                /></label>
              </div>
              <Collapsible :unmount-on-hide="false">
                <CollapsibleTrigger>设置非标准表头</CollapsibleTrigger>
                <CollapsibleContent>
                  <div class="form-grid">
                    <label v-for="column in columns" :key="column.key"
                      >{{ column.label }}<Input v-model="mapping[column.key]" :name="column.key"
                    /></label>
                  </div>
                </CollapsibleContent>
              </Collapsible>
              <div class="form-actions">
                <Button type="submit" :disabled="busy">
                  <LoadingIndicator :active="action === 'inspect'" />
                  {{ action === 'inspect' ? '读取中…' : '读取地图' }}
                </Button>
              </div>
            </fieldset>
          </form>
        </CollapsibleContent>
      </Collapsible>
      <section v-if="preview" class="home-preview" aria-label="核对工程并绑定目录">
        <Separator class="mb-4" />
        <div class="section-heading">
          <h3 ref="previewHeading" tabindex="-1" :autofocus="bindingOpen && !sourceOpen">{{
            preview.requiresReview ? '核对地图条目' : '绑定本机工程'
          }}</h3>
          <span class="muted">{{ preview.rows.length }} 个条目</span>
        </div>
        <WorkbenchErrorAlert v-if="sourceReadError" :feedback="sourceReadError" />
        <Alert v-else-if="!sourceCurrent && !error" class="notice warning">请重新读取当前地图后继续绑定。</Alert>
        <Alert v-if="preview.warnings.length" class="notice warning">
          <ul>
            <li v-for="warning in preview.warnings" :key="warning">{{ warning }}</li>
          </ul>
        </Alert>
        <form
          v-if="preview.requiresReview"
          class="form-stack"
          aria-label="人工核对地图"
          @submit.prevent="reviewRows"
        >
          <fieldset :disabled="busy" class="plain-fieldset form-stack">
            <legend class="sr-only">待核对的工程条目</legend>
            <p class="muted">补齐实际工程身份与资料后采用条目，原仓库地图继续维护关系。</p>
            <div class="scroll-frame" :style="manualEntries.length > 8 ? { '--scroll-edge-top': '36px' } : undefined">
              <div
                v-scroll-edges.frame
                class="table-scroll home-review"
                :class="{ 'table-scroll-capped': manualEntries.length > 8 }"
                tabindex="0"
                role="region"
                aria-label="人工核对的地图条目"
              >
              <Table class="spec-table">
                <TableCaption class="sr-only">
                  可编辑的 Home 工程条目
                </TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">工程身份</TableHead>
                    <TableHead scope="col">职责与资料</TableHead>
                    <TableHead scope="col">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow v-for="(row, index) in manualEntries" :key="index">
                    <TableCell>
                      <label
                        >工程标识<Input v-model="row.id" :name="`id-${index}`" required /></label
                      ><label
                        >Git 身份与子路径<Input
                          v-model="row.git"
                          :name="`git-${index}`"
                          spellcheck="false"
                          autocorrect="off"
                      /></label>
                    </TableCell>
                    <TableCell>
                      <label
                        >职责<Input
                          v-model="row.responsibility"
                          :name="`responsibility-${index}`" /></label
                      ><label
                        >资料入口<Input v-model="row.documents" :name="`documents-${index}`"
                      /></label>
                      <Collapsible :unmount-on-hide="false">
                        <CollapsibleTrigger>关联与定位提示</CollapsibleTrigger>
                        <CollapsibleContent>
                          <label
                            >关联<Input v-model="row.relations" :name="`relations-${index}`" /></label
                          ><label
                            >查找提示<Input v-model="row.hints" :name="`hints-${index}`"
                          /></label>
                        </CollapsibleContent>
                      </Collapsible>
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        :disabled="busy"
                        :aria-label="`移除第 ${index + 1} 个条目`"
                        @click="manualEntries.splice(index, 1)"
                        >移除</Button
                      >
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
              </div>
            </div>
            <div class="inline-actions">
              <Button type="button" variant="outline" :disabled="busy" @click="addEntry"
                >新增条目</Button
              ><Button type="submit" :disabled="busy || !sourceCurrent">
                <LoadingIndicator :active="action === 'review'" />
                {{ action === 'review' ? '保存中…' : '采用核对后的条目' }}
              </Button>
            </div>
            <Collapsible :unmount-on-hide="false">
              <CollapsibleTrigger>使用 JSON 编辑条目</CollapsibleTrigger>
              <CollapsibleContent>
                <label
                  >条目 JSON<Textarea
                    v-model="manualRows"
                    name="rows"
                    rows="8"
                    spellcheck="false"
                    autocorrect="off"
                  /></label
                ><Button type="button" variant="outline" :disabled="busy" @click="applyJson"
                  >将 JSON 填入表格</Button
                >
              </CollapsibleContent>
            </Collapsible>
          </fieldset>
        </form>
        <template v-else>
          <div class="scroll-frame" :style="preview.rows.length > 8 ? { '--scroll-edge-top': '36px' } : undefined">
            <div
              v-scroll-edges.frame
              class="table-scroll home-bindings"
              :class="{ 'table-scroll-capped': preview.rows.length > 8 }"
              tabindex="0"
              role="region"
              aria-label="Home 本机目录绑定"
            >
            <Table class="spec-table">
              <TableCaption class="sr-only">
                地图工程与本机目录
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">工程</TableHead>
                  <TableHead scope="col">职责与资料</TableHead>
                  <TableHead scope="col">本机绝对路径</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="row in preview.rows" :key="row.id">
                  <TableHead scope="row">
                    {{ row.id }}<span class="row-sub path-text">{{ row.git }}</span>
                  </TableHead>
                  <TableCell>
                    {{ row.responsibility }}
                    <Collapsible v-if="row.documents || row.relations || row.hints">
                      <CollapsibleTrigger>资料与关联</CollapsibleTrigger>
                      <CollapsibleContent>
                        <p class="preserve-lines">{{ row.documents }}</p>
                        <p class="muted">{{ row.relations }}</p>
                        <p class="muted">{{ row.hints }}</p>
                      </CollapsibleContent>
                    </Collapsible>
                  </TableCell>
                  <TableCell>
                    <label :for="`${formId}-${row.id}`" class="sr-only"
                      >{{ row.id }} 的本机目录</label
                    ><Input
                      :id="`${formId}-${row.id}`"
                      v-model="bindings[row.id]"
                      :list="`${formId}-roots`"
                      name="binding"
                      :disabled="busy"
                      spellcheck="false"
                      autocorrect="off"
                      autocapitalize="none"
                      placeholder="选择已登记目录或填写路径"
                    />
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            </div>
          </div>
          <datalist :id="`${formId}-roots`">
            <option v-for="project in projectRoots" :key="project.root" :value="project.root">
              {{ project.name }}
            </option>
          </datalist>
          <div class="form-actions">
            <Button type="button" variant="outline" :disabled="busy" @click="dismissEditor"
              >{{ bindingOpen ? '取消' : '稍后绑定' }}</Button
            ><Button type="button" :disabled="busy || !sourceCurrent" @click="save">
              <LoadingIndicator :active="action === 'bind'" />
              {{ action === 'bind' ? '保存中…' : '保存工程绑定' }}
            </Button>
          </div>
        </template>
      </section>
    </DefineHomeForm>
    <div v-if="importOpen" :id="formId" class="home-task-inline">
      <HomeForm />
    </div>
    <ModalDialog
      :model-value="bindingOpen"
      :title="managedHome ? `管理绑定 · ${homeName(managedHome)}` : '管理绑定'"
      :busy="busy"
      :focus-fallback="bindingFocusFallback"
      class="home-binding-dialog"
      @update:model-value="dismissEditor"
    >
      <HomeForm v-if="bindingOpen" />
    </ModalDialog>
    <ModalDialog
      :model-value="!!removal" title="移除产品 Home" :busy="busy" :focus-fallback="removalFocusFallback"
      class="home-remove-dialog" @update:model-value="removal = undefined"
    >
      <div v-if="removal" class="form-stack">
        <div class="wrap-anywhere">
          <strong>{{ homeName(removal) }}</strong>
          <p class="row-sub path-text">{{ removal.root }} / {{ removal.sourcePath }}</p>
        </div>
        <p>从产品 Home 列表移除这条登记？{{ selectedHomeId === removal.id ? '当前将退出此 Home。' : '' }}</p>
        <p class="muted">保留本机文件、工程登记和已有绑定。重新导入原地图即可恢复。</p>
        <WorkbenchErrorAlert v-if="removalError" :feedback="removalError" />
        <p v-else-if="removalChanged" class="warning-text" role="status">Home 登记已变化，请关闭后重新核对。</p>
        <div class="form-actions">
          <Button type="button" variant="outline" autofocus :disabled="busy" @click="removal = undefined">取消</Button>
          <Button type="button" variant="destructive" :disabled="busy || removalChanged" @click="confirmRemove">
            <LoadingIndicator :active="action === 'remove'" />
            {{ action === 'remove' ? '正在移除…' : '确认移除' }}
          </Button>
        </div>
      </div>
    </ModalDialog>
  </Card>
</template>
<style scoped>
.home-manager {
  margin-bottom: 16px;
  padding: 12px 16px;
}
.home-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
}
.home-heading-copy {
  display: flex;
  flex: 1 1 7rem;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
  min-width: 0;
}
.home-heading-copy p {
  font-size: 12px;
}
.home-heading-loading {
  align-self: center;
  width: min(100%, 156px);
}
.home-manager > :deep(.notice) {
  margin-block: 10px 0;
}
.home-list {
  margin-top: 10px;
}
.home-record {
  border-top: 1px solid var(--yss-colors-border);
  padding-block: 8px;
}
.home-record:last-child {
  padding-bottom: 0;
}
.home-record-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}
.home-record-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.home-remove { color: var(--brand-color-text-secondary); }
.home-remove:is(:hover, :focus-visible) { color: var(--workbench-danger, #a12830); }
:global(.workbench-dialog.home-remove-dialog) {
  width: min(420px, calc(100% - 24px));
}
.home-identity {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.home-member-list {
  margin-block-start: 8px;
}
.home-member-list .path-text { overflow-wrap: anywhere; }
.home-count {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.binding-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.binding-list li {
  display: grid;
  grid-template-columns: minmax(100px, 0.5fr) minmax(0, 1fr);
  gap: 18px;
  padding: 6px 0;
}
:global(.workbench-dialog.home-binding-dialog) {
  height: min(680px, 85dvh);
  width: min(960px, calc(100% - 24px));
}
.home-task-inline {
  margin-top: 10px;
  border-top: 1px solid var(--yss-colors-border);
}
.home-preview {
  margin-top: 18px;
}
.home-bindings :deep(table),
.home-review :deep(table) {
  min-width: 680px;
}
.home-bindings :deep(td),
.home-bindings :deep(th) {
  white-space: normal;
  overflow-wrap: anywhere;
  min-width: 180px;
}
.home-bindings :deep(td:last-child) {
  width: 42%;
  min-width: 280px;
}
.home-review :deep(td) {
  min-width: 250px;
  vertical-align: top;
}
.home-review :deep(td:last-child) {
  min-width: 70px;
}
.home-review :deep(label) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
.source-step :deep([data-slot='collapsible-trigger']) {
  font-weight: 550;
}
@media (width < 720px) {
  .home-record-heading {
    flex-wrap: wrap;
    gap: 4px 12px;
  }
  .home-identity {
    flex-basis: 100%;
  }
  .home-record-actions {
    flex-basis: 100%;
  }
  .home-count {
    margin-right: auto;
  }
}
</style>
