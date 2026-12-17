<script setup lang="ts">
import { computed, onMounted, reactive, shallowRef, useId } from 'vue'
import { ArrowRight, FolderOpen, Folder, CircleAlert } from '@lucide/vue'
import PreparationRole from './PreparationRole.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import type { PreparationInput, PreparationTarget } from '@yss/protocol/contracts/bot-project-preparation'
import type { ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import { chooseDesktopProjectDirectory } from '@/services/desktop-window'
import { dshWorkbenchView } from '@/services/workbench'
import { getEngineeringCatalog, type EngineeringCatalog } from '@/services/workbench-engineering'
import type { ProjectPreparation, SetupScenarioCatalogItem, SetupScenarioCatalogView } from '@/services/workbench-bots'
import { homeRoles, parentPath, projectPath, readinessLabel, recommendation, rndScenario, roleLabel, vFolderEnd } from './preparation-project'

const props = defineProps<{
  sessionId: string
  scenario: SetupScenarioCatalogItem
  projects: SetupScenarioCatalogView['projects']
  selected?: ProjectReadiness
  edit?: ProjectPreparation
  busy: boolean
  issue?: string
}>()
const emit = defineEmits<{ preview: [input: PreparationInput]; close: [] }>()
const id = useId()
const channel = props.scenario.id === rndScenario
const initial = props.edit?.input
const roles: readonly string[] = channel ? homeRoles : [props.scenario.cliProfile]
const locked = props.selected
const existing = locked?.path ?? props.projects.find(p => p.id === locked?.projectId)?.rootPath
const canPick = chooseDesktopProjectDirectory && !dshWorkbenchView.value
const parents = computed(() => [...new Set(props.projects.map(p => parentPath(p.rootPath ?? '')).filter(Boolean))])
const initialRoot = initial?.targets[0]?.root ?? existing ?? ''
const folder = initialRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
const product = shallowRef(channel ? initial?.name ?? '' : '')
const name = shallowRef(channel ? folder.replace(/-spec$/, '') : initial?.name || folder)
const parent = shallowRef(parentPath(initialRoot) || parents.value[0] || '')
const picker = shallowRef(false)
const error = shallowRef('')
const busy = computed(() => picker.value || props.busy)
const recommended = recommendation(props.scenario)
const kinds = [
  { label: '新建', value: 'new' }, { label: '复用已有', value: 'reuse' }, { label: '暂不接入', value: 'skip' },
]
type Mode = 'ddd' | 'mvc' | 'vue' | 'resources' | 'git' | 'reuse' | 'skip'
type Row = {
  role: string
  entryId: string
  mode: Mode
  location?: string
  reuseRoot: string
  skills: boolean
  attach: boolean
  commit: boolean
}
function choices(role: string) {
  const options: { label: string; value: Mode }[] = []
  if (!locked || locked.actions?.includes('generate')) {
    if (role === 'backend') options.push({ label: 'DDD 脚手架', value: 'ddd' }, { label: 'MVC 脚手架', value: 'mvc' })
    if (role === 'frontend') options.push({ label: 'Vue 3 脚手架', value: 'vue' })
  }
  if (props.scenario.id !== 'spec-reviewer' && (!locked || locked.actions?.includes('new')))
    options.push({ label: role === 'spec' ? '规格工程' : '仅 YSS 工程资源', value: 'resources' })
  if (!channel && (!locked || locked.actions?.includes('attach') || locked.actions?.includes('reuse')))
    options.push({ label: '接入已有工程', value: 'reuse' })
  if (!channel && (!locked || locked.actions?.includes('git'))) options.push({ label: '仅初始化 Git', value: 'git' })
  return options
}
function defaultMode(role: string): Mode {
  if (!channel && !recommended && choices(role).some(m => m.value === 'reuse')) return 'reuse'
  return choices(role)[0]?.value ?? 'resources'
}
function initialMode(role: string, t?: PreparationTarget): Mode {
  if (!initial) return defaultMode(role)
  if (!t) return 'skip'
  if (props.edit?.entries.some(entry => entry.role === role && entry.done)) return 'reuse'
  if (t.kind !== 'new') return t.kind
  if (role === 'frontend' && initial.frontendVue) return 'vue'
  if (role === 'backend' && initial.backend && initial.backend !== 'none') return initial.backend
  return 'resources'
}
function derived(role: string) {
  return name.value.trim() ? projectPath(parent.value, name.value.trim() + (channel ? '-' + role : '')) : ''
}
const rows = reactive(roles.map((role): Row => {
  const target = initial?.targets.find(t => t.role === role)
  const mode = initialMode(role, target)
  return {
    role, mode, entryId: target?.entryId ?? role,
    location: target && target.kind !== 'reuse' && target.root !== derived(role) ? target.root : undefined,
    reuseRoot: existing ?? target?.root ?? '',
    skills: target?.installSkills ?? true,
    attach: target?.kind === 'reuse' && !!target.installSkills,
    commit: !!target?.commit,
  }
}))
const creating = (row: Row) => row.mode !== 'skip' && row.mode !== 'reuse'
const scaffold = (row: Row) => ['ddd', 'mvc', 'vue'].includes(row.mode)
const reuseHome = computed(() => channel && rows.some(row => row.role === 'spec' && row.mode === 'reuse'))
const included = computed(() => rows.filter(r => r.mode !== 'skip').length)
const needsParent = computed(() => !locked && rows.some(creating))
const backend = computed(() => rows.find(r => r.mode === 'ddd' || r.mode === 'mvc')?.mode as 'ddd' | 'mvc' | undefined)
const groupId = shallowRef(initial?.groupId ?? '')
const basePackage = shallowRef(initial?.basePackage ?? '')
const recipe = shallowRef(initial?.recipeId ?? '')
const catalog = shallowRef<EngineeringCatalog['scaffold']>()
const recipes = computed(() => catalog.value?.platforms.flatMap(platform => platform.recipes.map(r => ({
  label: 'Boot ' + platform.springBootVersion + ' · Java ' + platform.javaVersion + ' · ' + r.bom.version,
  description: r.id, value: r.id,
}))) ?? [])
const engine = shallowRef<'loading' | 'legacy' | 'available' | 'missing'>('loading')
const hasGeneration = computed(() => rows.some(row => row.mode === 'resources' || scaffold(row) || (row.mode === 'reuse' && row.attach)))
const unsupported = computed(() => (engine.value === 'missing' && hasGeneration.value) ||
  (engine.value === 'legacy' && rows.some(row => scaffold(row) && props.projects.some(p => p.rootPath === root(row)))))
onMounted(async () => {
  try {
    const data = await getEngineeringCatalog()
    catalog.value = data.scaffold
    engine.value = data.scaffold?.intoEmpty ? 'available' : 'legacy'
    if (!recipe.value) recipe.value = data.scaffold?.defaultRecipeId ?? ''
  } catch {
    engine.value = 'missing'
  }
})
function setKind(row: Row, kind: string) {
  row.mode = kind === 'new' ? defaultMode(row.role) : kind === 'reuse' ? 'reuse' : 'skip'
}
function root(row: Row) {
  return (existing ?? (row.mode === 'reuse' ? row.reuseRoot : row.location ?? derived(row.role))).trim()
}
async function pick(row?: Row) {
  if (!chooseDesktopProjectDirectory || !canPick || busy.value) return
  picker.value = true
  error.value = ''
  try {
    const path = await chooseDesktopProjectDirectory()
    if (path && row) row.reuseRoot = path
    else if (path) parent.value = path
  } catch {
    error.value = '无法打开目录选择窗口，请手动输入绝对路径。'
  } finally { picker.value = false }
}
function target(row: Row): PreparationTarget {
  const kind = row.mode === 'reuse' || row.mode === 'git' ? row.mode : 'new'
  return {
    role: row.role, entryId: reuseHome.value ? row.entryId.trim() : row.role, root: root(row), kind,
    installSkills: kind === 'reuse' ? row.attach : kind === 'new' && (!scaffold(row) || row.skills),
    commit: kind === 'new' && engine.value === 'available' && row.commit,
  }
}
function preview() {
  if (busy.value || unsupported.value || engine.value === 'loading') return
  error.value = ''
  const targets = rows.filter(row => row.mode !== 'skip').map(target)
  if (targets.some(t => !/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(t.root))) {
    error.value = '请检查目标目录，每个工程都需要本机绝对路径。'
    return
  }
  if (new Set(targets.map(t => t.entryId)).size !== targets.length) {
    error.value = '地图标识不能重复，请核对各工程的标识。'
    return
  }
  if (new Set(targets.map(t => t.root)).size !== targets.length) {
    error.value = '各工程需要使用不同的目录。'
    return
  }
  const title = channel ? product.value.trim() : locked?.name ?? (rows[0]?.mode === 'reuse'
    ? targets[0]?.root.split(/[\\/]/).filter(Boolean).at(-1) : name.value.trim())
  if (!title || (needsParent.value && (!name.value.trim() || /[\\/]/.test(name.value) || /^\.{1,2}$/.test(name.value.trim())))) {
    error.value = channel ? '请填写产品名和有效的工程标识。' : '请填写有效的工程名。'
    return
  }
  emit('preview', {
    setupSessionId: props.sessionId, scenarioId: props.scenario.id, name: title, targets,
    backend: backend.value ?? 'none', frontendVue: rows.some(row => row.mode === 'vue'),
    ...(backend.value ? { groupId: groupId.value.trim(), basePackage: basePackage.value.trim(), recipeId: recipe.value || undefined } : {}),
  })
}
</script>

<template>
  <form class="preparation-form" @submit.prevent="preview">
    <div class="form-scroll">
      <slot />
      <fieldset :disabled="busy">
        <datalist :id="id + '-parents'"><option v-for="path in parents" :key="path" :value="path" /></datalist>
        <datalist :id="id + '-projects'"><option v-for="p in projects" :key="p.id" :value="p.rootPath">{{ p.name }}</option></datalist>
        <div v-if="locked" class="current-target">
          <strong>{{ locked.name }}</strong>
          <span>{{ readinessLabel(locked) }}</span>
          <div class="path-label"><Folder :size="14" />{{ existing }}</div>
        </div>
        <div v-if="channel || needsParent" class="fields basics" :class="{ product: channel && needsParent }">
          <label v-if="channel">产品名称<Input v-model="product" placeholder="例如 人事管理" maxlength="96" required /></label>
          <label v-if="needsParent">{{ channel ? '项目标识' : '工程名称' }}
            <Input v-model="name" placeholder="例如 staff" maxlength="96" required />
          </label>
          <div v-if="needsParent" class="picker">
            <label>存放目录<Input v-model="parent" v-folder-end :list="id + '-parents'" :title="parent" placeholder="输入本机绝对路径" /></label>
            <Button v-if="canPick" type="button" variant="outline" size="sm" aria-label="选择父目录" @click="pick()"><FolderOpen />选择</Button>
          </div>
        </div>
        <p v-if="engine === 'loading'" role="status" class="hint">正在核对 CLI 支持的初始化方式…</p>
        <p v-if="engine === 'legacy'" class="hint">当前 CLI 无法在已有目录生成应用或提交生成文件。请指定新目录、仅安装工程资源或升级 CLI。</p>
        <p v-if="engine === 'missing'" class="hint">无法读取 CLI，请核对安装后重试，也可复用 Git 工程或仅初始化 Git。</p>
        <section v-for="row in rows" :key="row.role" class="target" :aria-label="roleLabel[row.role] + '工程'">
          <PreparationRole :role="row.role" :channel="channel" />
          <div class="settings">
            <div class="modes">
              <SingleSelect v-if="channel" class="origin" :aria-label="roleLabel[row.role] + '工程来源'" :disabled="busy"
                :model-value="creating(row) ? 'new' : row.mode" :options="row.role === 'spec' ? kinds.slice(0, 2) : kinds"
                @update:model-value="setKind(row, $event)" />
              <SingleSelect v-if="!channel || (creating(row) && choices(row.role).length > 1)" class="mode" :disabled="busy"
                :aria-label="roleLabel[row.role] + '初始化方式'" :model-value="row.mode" :options="choices(row.role)"
                @update:model-value="row.mode = $event as Mode" />
              <span v-if="row.mode === 'skip'" class="hint">成员未分配工程，仅可只读答复</span>
              <span v-else-if="channel && row.role === 'spec' && creating(row)" class="hint">规格工程 · 产品 Home</span>
              <span v-else-if="!channel && !recommended" class="hint">建议优先关联已有工程</span>
              <span v-else-if="!channel && row.mode === defaultMode(row.role) && creating(row) && row.mode !== 'git'" class="text-primary">推荐</span>
              <label v-if="reuseHome && row.mode !== 'skip'" class="map-key">
                地图标识<Input v-model="row.entryId" :aria-label="roleLabel[row.role] + '地图标识'" maxlength="100" required />
              </label>
            </div>
            <template v-if="row.mode !== 'skip'">
              <div v-if="!locked" class="picker">
                <div class="path-input">
                  <Folder :size="14" aria-hidden="true" />
                  <Input v-if="row.mode === 'reuse'" v-model="row.reuseRoot" v-folder-end :list="id + '-projects'" :aria-label="roleLabel[row.role] + '已有目录'"
                    :title="row.reuseRoot" placeholder="选择已有工程或输入 Git 仓库绝对路径" required />
                  <Input v-else v-folder-end :model-value="root(row)" :aria-label="roleLabel[row.role] + '目标目录'" :title="root(row)"
                    placeholder="自动填入目标目录，可单独修改" required @update:model-value="row.location = String($event)" />
                </div>
                <Button v-if="row.mode === 'reuse' && canPick" type="button" variant="outline" size="sm"
                  :aria-label="'选择' + roleLabel[row.role] + '已有目录'" @click="pick(row)"><FolderOpen />选择</Button>
                <Button v-else-if="creating(row) && row.location !== undefined" type="button" variant="ghost" size="sm"
                  @click="row.location = undefined">恢复建议</Button>
              </div>
              <div v-if="row.role === 'backend' && backend" class="fields java">
                <label>Group ID<Input v-model="groupId" placeholder="com.example" required /></label>
                <label>基础包名<Input v-model="basePackage" placeholder="com.example.staff" required /></label>
                <label v-if="recipes.length" class="recipe">平台配方
                  <SingleSelect v-model="recipe" :options="recipes" :title="recipes.find(item => item.value === recipe)?.label" aria-label="Java 平台配方" placeholder="使用 CLI 默认配方" :disabled="busy" />
                </label>
              </div>
              <div v-if="row.mode === 'reuse'" class="options">
                <label v-if="!locked || locked.actions?.includes('attach')" class="check">
                  <Checkbox v-model="row.attach" :disabled="busy" />若未安装，接入对应的 YSS 技能
                </label>
                <span class="hint">保留已有代码和未提交改动</span>
              </div>
              <div v-else-if="row.mode !== 'git' && (scaffold(row) || engine === 'available')" class="options">
                <label v-if="scaffold(row)" class="check"><Checkbox v-model="row.skills" :disabled="busy" />安装对应技能</label>
                <label v-if="engine === 'available'" class="check"><Checkbox v-model="row.commit" :disabled="busy" />仅在本地提交本次生成的文件</label>
              </div>
              <p v-else-if="row.mode === 'git'" class="hint">仅准备本地 Git 基线，不生成源码或安装资源。</p>
            </template>
          </div>
        </section>
      </fieldset>
    </div>
    <p v-if="error || issue" role="alert" class="prepare-error"><CircleAlert :size="16" />{{ error || issue }}</p>
    <div class="prepare-actions">
      <span class="hint">{{ channel ? included + ' 个工程 · 1 个产品 Home' : '预览不会写入工程目录' }}</span>
      <Button type="button" variant="outline" size="sm" @click="emit('close')">取消</Button>
      <Button type="submit" :disabled="busy || unsupported || engine === 'loading'" size="sm">
        {{ props.busy ? '正在预览…' : '预览工程变更' }}<ArrowRight />
      </Button>
    </div>
  </form>
</template>

<style scoped>
.preparation-form { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.form-scroll { padding: 0 var(--prep-inset); min-height: 0; overflow: auto; overscroll-behavior: contain; container-type: inline-size; }
fieldset { padding: 0; border: 0; min-width: 0; margin: 0; }
.current-target, .basics { padding: 16px 0; }
.current-target { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.current-target span, .hint, .path-label { color: var(--brand-color-text-secondary); }
.path-label { display: flex; width: 100%; gap: 7px; align-items: center; }
.path-label svg { flex: none; }
.fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr); gap: 10px; }
.product { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.7fr); }
.java { grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr); }
.recipe { grid-column: 1/-1; }
.fields label { display: grid; min-width: 0; grid-template-columns: minmax(0,1fr); gap: 4px; font-weight: 500; }
.target { display: grid; grid-template-columns: 116px minmax(0,1fr); gap: 12px; border-top: 1px solid var(--yss-colors-border); padding: 14px 0; }
.project-role { align-self: start; min-height: 30px; }
.settings { display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; }
.picker, .modes, .options, .check, .map-key { display: flex; align-items: center; gap: 8px; min-width: 0; }
.picker { align-items: end; }
.picker > :first-child { min-width: 0; flex: 1; }
.path-input { position: relative; }
.path-input > svg { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--brand-color-text-secondary); pointer-events: none; }
.path-input :deep(input) { padding-inline-start: 31px; }
.modes, .options { flex-wrap: wrap; }
.options { gap: 6px 20px; }
.check { min-height: 20px; cursor: pointer; }
.map-key { margin-left: auto; }
.map-key :deep(input) { width: 108px; }
.preparation-form :deep(:is([data-slot="select-trigger"],[data-slot="input"])) { height: 30px; min-width: 0; font-size: 12px; font-weight: 400; color: var(--brand-color-text); }
.recipe :deep([role="combobox"]) { width: 100%; }
.modes :deep(.origin) { width: 112px; }
.modes :deep(.mode) { width: 168px; }
fieldset > p { margin-block: 10px; }
@container (min-width: 685px) {
  .java { grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr) minmax(270px, 1.9fr); }
  .recipe { grid-column: auto; }
}
@container (max-width: 615px) {
  .target { grid-template-columns: minmax(0,1fr); gap: 7px; }
  .project-role { min-height: 20px; }
  .product .picker { grid-column: 1/-1; }
  .product { grid-template-columns: repeat(2, minmax(0,1fr)); }
}
@container (max-width: 400px) {
  .fields:not(.product) { grid-template-columns: minmax(0, 1fr); }
  .modes :deep(.origin) { width: 98px; }
  .modes :deep(.mode) { flex: 1; min-width: 146px; }
  .map-key { margin-left: 0; }
}
@media (max-width: 580px), (pointer: coarse) {
  .preparation-form :deep(:is([data-slot="select-trigger"],[data-slot="input"],[data-slot="button"])) { height: 42px; }
  .check { min-height: 38px; }
  .options { gap: 0 16px; }
}
</style>
