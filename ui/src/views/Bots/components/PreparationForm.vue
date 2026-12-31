<script setup lang="ts">
import PreparationGuide from './PreparationGuide.vue'
import PreparationDirectory from './PreparationDirectory.vue'
import { watch, computed, onMounted, reactive, shallowRef, useId } from 'vue'
import { ArrowRight, FolderOpen, Folder, CircleAlert } from '@lucide/vue'
import { useProjectPathCheck } from '../hooks/useProjectPathCheck'
import ProjectPathFeedback from './ProjectPathFeedback.vue'
import type { PathTarget, PathRole } from '@yss/protocol/contracts/project-path-check'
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
import { recipeEvidence } from '@/lib/engineering-status'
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
const name = shallowRef(channel ? initial?.projectKey ?? '' : initial?.name || folder)
const parent = shallowRef(channel ? initial?.sharedParent ?? '' : parentPath(initialRoot) || parents.value[0] || '')
const picker = shallowRef(false)
const error = shallowRef('')
const busy = computed(() => picker.value || props.busy)
const recommended = recommendation(props.scenario)
const kinds = [
  { label: '新建', value: 'new' }, { label: '复用已有', value: 'reuse' }, { label: '暂不接入', value: 'skip' },
]
type Mode = 'ddd7' | 'ddd' | 'mvc' | 'vue' | 'resources' | 'git' | 'reuse' | 'skip'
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
    if (role === 'backend') options.push({ label: channel ? '七模块 DDD · 推荐' : '七模块 DDD', value: 'ddd7' }, { label: '六模块 DDD', value: 'ddd' }, { label: 'MVC 脚手架', value: 'mvc' })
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
  if (!channel && choices(role).some(m => m.value === 'ddd')) return 'ddd'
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
function derived(role: string, productLayout = false) {
  const key = name.value.trim()
  const base = productLayout ? projectPath(parent.value, key) : parent.value
  return key ? projectPath(base, key + (channel ? '-' + role : '')) : ''
}
const rows = reactive(roles.map((role): Row => {
  const target = initial?.targets.find(t => t.role === role)
  const mode = initialMode(role, target)
  return {
    role, mode, entryId: target?.entryId ?? role,
    location: target && target.kind !== 'reuse' &&
      ((channel && target.fillMode !== 'shared') || target.root !== derived(role, initial?.layout === 'product')) ? target.root : undefined,
    reuseRoot: existing ?? target?.root ?? '',
    skills: target?.installSkills ?? true,
    attach: target?.kind === 'reuse' && !!target.installSkills,
    commit: !!target?.commit,
  }
}))
const creating = (row: Row) => row.mode !== 'skip' && row.mode !== 'reuse'
const scaffold = (row: Row) => ['ddd7', 'ddd', 'mvc', 'vue'].includes(row.mode)
const reuseHome = computed(() => channel && rows.some(row => row.role === 'spec' && row.mode === 'reuse'))
const included = computed(() => rows.filter(r => r.mode !== 'skip').length)
const autoPath = computed(() => rows.some(row => creating(row) && row.location === undefined))
const needsParent = computed(() => !locked && rows.some(creating))
const backend = computed(() => rows.find(r => r.mode === 'ddd7' || r.mode === 'ddd' || r.mode === 'mvc')?.mode as 'ddd7' | 'ddd' | 'mvc' | undefined)
const groupId = shallowRef(initial?.groupId ?? (channel ? 'com.example' : ''))
const packageOverride = shallowRef(initial?.basePackage)
const basePackage = computed({
  get: () => packageOverride.value ?? (channel && name.value.trim() ? groupId.value.trim()+'.'+name.value.trim().toLowerCase().replace(/[-_]/g,'') : ''),
  set: value => { packageOverride.value = value },
})
const checkMode = shallowRef(initial?.verify)
const projectVersion = shallowRef(initial?.projectVersion ?? '1.0.0-SNAPSHOT')
const domain = shallowRef(initial?.businessDomain ?? '')
const team = shallowRef(initial?.teamSize ?? '')
const scope = shallowRef(initial?.productScope ?? '')
const local = shallowRef(initial?.localBinding ?? true)
const fill = shallowRef(initial?.fillMissing ?? false)
const guide = computed(() => rows.map(row => ({role:row.role, mode:row.mode, root:root(row)})))
const recipe = shallowRef(initial?.recipeId ?? '')
const catalog = shallowRef<EngineeringCatalog['scaffold']>()
const recipes = computed(() => catalog.value?.platforms.flatMap(platform => platform.recipes.map(r => ({
  label: 'Boot ' + platform.springBootVersion + ' · Java ' + platform.javaVersion + ' · ' + r.bom.version + ' · ' + recipeEvidence(r.evidenceStatus),
  description: r.id, value: r.id, recipe: r,
}))) ?? [])
const currentRecipe = computed(() => recipes.value.find(option => option.value === recipe.value)?.recipe)
const engine = shallowRef<'loading' | 'legacy' | 'available' | 'missing'>('loading')
const hasGeneration = computed(() => rows.some(row => row.mode === 'resources' || scaffold(row) || (row.mode === 'reuse' && row.attach)))
const missingSeven = computed(() => backend.value==='ddd7' && engine.value!=='loading' && !catalog.value?.architectures?.includes('ddd7'))
const unsupported = computed(() => missingSeven.value || (engine.value === 'missing' && hasGeneration.value) ||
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
  return (existing ?? (row.mode === 'reuse' ? row.reuseRoot : row.location ?? derived(row.role, channel && !reuseHome.value))).trim()
}
const paths = useProjectPathCheck(() => {
  if (!channel || locked) return
  return {
    source: 'setup', setupSessionId: props.sessionId, scenarioId: rndScenario,
    projectKey: name.value.trim(), sharedParent: parent.value.trim(),
    targets: rows.filter(row => row.mode !== 'skip').map((row): PathTarget => {
      const base = { role: row.role as PathRole, root: root(row) }
      if (row.mode === 'reuse') return { ...base, kind: 'reuse' }
      const generation = row.mode === 'ddd7' || row.mode === 'ddd' || row.mode === 'mvc' || row.mode === 'vue' ? row.mode : 'resources'
      return { ...base, kind: 'new', generation, fillMode: row.location === undefined ? 'shared' : 'manual' }
    }),
  }
})
function useParent(path: string) {
  parent.value = path
  error.value = ''
  paths.flush()
}
function chooseParent() {
  if (canPick) void pick()
  else document.getElementById(id + '-parent')?.focus()
}
async function pick(row?: Row) {
  if (!chooseDesktopProjectDirectory || !canPick || busy.value) return
  picker.value = true
  error.value = ''
  try {
    const start = channel ? (row?.reuseRoot || parent.value).trim() : ''
    const path = await chooseDesktopProjectDirectory(start || undefined)
    if (path && row) {
      row.reuseRoot = path
      paths.flush()
    } else if (path) useParent(path)
  } catch {
    error.value = '无法打开目录选择窗口，请手动输入绝对路径。'
  } finally { picker.value = false }
}
function target(row: Row): PreparationTarget {
  const kind = row.mode === 'reuse' || row.mode === 'git' ? row.mode : 'new'
  return {
    role: row.role, entryId: reuseHome.value ? row.entryId.trim() : channel ? name.value.trim() + '-' + row.role : row.role, root: root(row), kind,
    ...(channel && !paths.legacy && kind === 'new'
      ? {fillMode: row.location === undefined ? 'shared' as const : 'manual' as const} : {}),
    installSkills: kind === 'reuse' ? row.attach : kind === 'new' && (!scaffold(row) || row.skills),
    commit: kind === 'new' && engine.value === 'available' && row.commit,
  }
}
const defaults = () => [product.value, name.value, domain.value, team.value, scope.value, groupId.value, basePackage.value, recipe.value, projectVersion.value,local.value,fill.value]
watch(defaults, () => { checkMode.value=undefined; for(const row of rows) row.commit=false })
for (const row of rows) {
  watch(() => [root(row),row.mode,row.entryId,row.skills,row.attach], () => { checkMode.value=undefined; row.commit=false })
}
function focusTarget(role:string) {
  const el=document.getElementById(id+'-target-'+role)
  el?.scrollIntoView({block:'nearest'})
  el?.querySelector<HTMLElement>('button,input')?.focus({preventScroll:true})
}
async function preview() {
  if (busy.value || unsupported.value || engine.value === 'loading') return
  error.value = ''
  if (channel && !(reuseHome.value ? /^[\p{L}\p{N}_.-]+$/u : /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).test(name.value.trim())) {
    error.value='项目标识以小写字母开头，使用小写字母、数字，词间可用单个短横线。'
    document.getElementById(id+'-key')?.focus()
    return
  }
  if (channel && (!/^[\p{L}\p{N} _.-]{1,96}$/u.test(product.value.trim()) || /^\.{1,2}$/.test(product.value.trim()))) {
    error.value='产品名称支持中文、英文、数字、空格、点、短横线和下划线，请勿填写路径。'
    document.getElementById(id+'-product')?.focus()
    return
  }
  const reserved=/^(?:abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|null|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|void|volatile|while|true|false|record|sealed|permits|yield|var)$/
  const badPackage = basePackage.value.trim().split('.').some(part=>!/^[a-z][a-z0-9]*$/.test(part)||reserved.test(part))
  if (backend.value && (badPackage||!/^[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*$/.test(groupId.value.trim()))) {
    document.getElementById(id+(badPackage?'-package':'-group'))?.focus()
    error.value='请检查后端 Group ID 和基础包名，例如 com.example.care。'
    return
  }
  if (channel && !locked) {
    if (autoPath.value && !parent.value.trim()) {
      error.value = '请选择存放目录或手动填写完整的工程路径。'
      return
    }
    if (!await paths.ensure() || busy.value) return
  }
  const targets = rows.filter(row => row.mode !== 'skip').map(target)
  if (targets.some(t => !/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(t.root))) {
    error.value = '请检查目标目录，每个工程都需要本机绝对路径。'
    return
  }
  if (new Set(targets.map(t => t.entryId)).size !== targets.length) {
    focusTarget(targets.find((t,i)=>targets.some((other,j)=>i!==j&&other.entryId===t.entryId))!.role)
    error.value = '地图标识不能重复，请核对各工程的标识。'
    return
  }
  if (new Set(targets.map(t => t.root)).size !== targets.length) {
    error.value = '各工程需要使用不同的目录。'
    return
  }
  const title = channel ? product.value.trim() : locked?.name ?? (rows[0]?.mode === 'reuse'
    ? targets[0]?.root.split(/[\\/]/).filter(Boolean).at(-1) : name.value.trim())
  if (!title || (needsParent.value && (!channel || autoPath.value) && (!name.value.trim() || /[\\/]/.test(name.value) || /^\.{1,2}$/.test(name.value.trim())))) {
    error.value = channel ? '请填写产品名和有效的工程标识。' : '请填写有效的工程名。'
    return
  }
  emit('preview', {
    ...(channel ? { verify:checkMode.value,projectKey:name.value.trim(), sharedParent:parent.value.trim(),
      businessDomain:domain.value.trim()||undefined, teamSize:team.value.trim()||undefined,
      productScope:scope.value.trim()||undefined, localBinding:local.value,
      fillMissing:rows.some(r=>r.mode==='reuse') && fill.value, } : {}),
    setupSessionId: props.sessionId, scenarioId: props.scenario.id, name: title, targets,
    backend: backend.value ?? 'none', frontendVue: rows.some(row => row.mode === 'vue'),
    ...(backend.value ? { projectVersion:projectVersion.value.trim(), groupId: groupId.value.trim(), basePackage: basePackage.value.trim(), recipeId: recipe.value || undefined } : {}),
  })
}
</script>

<template>
  <form class="preparation-form" @submit.prevent="preview">
    <div class="form-scroll" :class="{'with-guide':channel}">
      <div class="form-column"><slot />
      <fieldset :disabled="busy" @focusout="paths.flush">
        <datalist :id="id + '-projects'"><option v-for="p in projects" :key="p.id" :value="p.rootPath">{{ p.name }}</option></datalist>
        <div v-if="locked" class="current-target">
          <strong>{{ locked.name }}</strong>
          <span>{{ readinessLabel(locked) }}</span>
          <div class="path-label"><Folder :size="14" />{{ existing }}</div>
        </div>
        <div v-if="channel || needsParent" class="fields basics" :class="{ product: channel && needsParent }">
          <label v-if="channel">产品名称<Input :id="id+'-product'" v-model="product" placeholder="例如 人事管理" maxlength="96" required /></label>
          <label v-if="channel || needsParent">{{ channel ? '项目标识' : '工程名称' }}
            <Input :id="id+'-key'" v-model="name" placeholder="例如 staff" maxlength="96" required />
          </label>
          <div v-if="needsParent && (!channel || autoPath)" class="picker">
            <PreparationDirectory :id="id + '-parent'" v-model="parent" :disabled="busy"
              :paths="channel && !paths.legacy ? paths.parents : parents" :checking="paths.checking"
              :include-current="paths.parentChecked || paths.result?.state === 'ready'"
              :recommended="paths.first?.parent" @choose="useParent" />
            <Button v-if="canPick" type="button" variant="outline" size="sm" aria-label="选择父目录" @click="pick()"><FolderOpen />选择</Button>
          </div>
        </div>
        <p v-if="channel && !reuseHome && autoPath && parent && name.trim()" class="hint path-label">
          产品目录 {{ projectPath(parent, name.trim()) }} · Spec 兼任 Home · Git 远程可稍后配置
        </p>
        <details v-if="channel && !reuseHome" class="additional">
          <summary>产品资料 · 选填<span>{{ [domain,team,scope].filter(Boolean).join(' · ') || '领域、团队规模与范围' }}</span></summary>
          <div class="fields">
            <label>业务领域<Input v-model="domain" maxlength="100" placeholder="例如 客户服务" /></label>
            <label>团队规模<Input v-model="team" maxlength="48" placeholder="例如 5 人" /></label>
            <label class="recipe">产品范围<Input v-model="scope" maxlength="240" placeholder="写入 Wiki 范围说明，留空为待定义" /></label>
          </div>
        </details>
        <ProjectPathFeedback v-if="channel && !locked" :check="paths" @use="useParent" @choose="chooseParent" />
        <section v-for="row in rows" :id="id+'-target-'+row.role" :key="row.role" class="target" :aria-label="roleLabel[row.role] + '工程'">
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
                地图标识<Input v-model="row.entryId" :aria-label="roleLabel[row.role] + '地图标识'" maxlength="128" required />
              </label>
            </div>
            <template v-if="row.mode !== 'skip'">
              <div v-if="!locked" class="picker">
                <div class="path-input">
                  <Folder :size="14" aria-hidden="true" />
                  <Input v-if="row.mode === 'reuse'" v-model="row.reuseRoot" :id="id + row.role" v-folder-end :list="id + '-projects'" :aria-label="roleLabel[row.role] + '已有目录'"
                    :title="row.reuseRoot" placeholder="选择已有工程或输入 Git 仓库绝对路径" required />
                  <Input v-else :id="id + row.role" v-folder-end :model-value="root(row)" :aria-label="roleLabel[row.role] + '目标目录'" :title="root(row)"
                    placeholder="自动填入目标目录，可单独修改" required @update:model-value="row.location = String($event)" />
                </div>
                <Button v-if="row.mode === 'reuse' && canPick" type="button" variant="outline" size="sm"
                  :aria-label="'选择' + roleLabel[row.role] + '已有目录'" @click="pick(row)"><FolderOpen />选择</Button>
                <Button v-else-if="creating(row) && row.location !== undefined" type="button" variant="ghost" size="sm"
                  @click="row.location = undefined">恢复建议</Button>
              </div>
              <ProjectPathFeedback v-if="channel && !locked" :check="paths" :role="row.role" :target-id="id + row.role" />
              <div v-if="row.role === 'backend' && backend" class="fields java">
                <label>Group ID<Input :id="id+'-group'" v-model="groupId" placeholder="com.example" required /></label>
                <label>基础包名<Input :id="id+'-package'" v-model="basePackage" placeholder="com.example.staff" required /></label>
                <label>工程版本<Input v-model="projectVersion" maxlength="80" required /></label>
                <label class="recipe">平台配方
                  <SingleSelect v-model="recipe" :options="recipes" :title="recipes.find(item => item.value === recipe)?.label"
                    aria-label="Java 平台配方" :placeholder="engine === 'loading' ? '正在读取平台配方…' : '使用 CLI 默认配方'" :disabled="busy || !recipes.length" />
                </label>
                <div v-if="currentRecipe" class="col-span-full text-xs">
                  <span>{{ recipeEvidence(currentRecipe.evidenceStatus) }} · 以配方目录为准，生成后仍需验证本工程。</span>
                  <p v-for="blocker in currentRecipe.blockers" :key="blocker" class="warning-text">{{ blocker }}</p>
                </div>
              </div>
              <div v-if="row.mode === 'reuse'" class="options">
                <label v-if="!locked || locked.actions?.includes('attach')" class="check">
                  <Checkbox v-model="row.attach" :disabled="busy" />若未安装，接入对应的 YSS 技能
                </label>
                <span class="hint">保留已有代码和未提交改动</span>
              </div>
              <div v-else-if="row.mode !== 'git' && (scaffold(row) || (!channel && engine === 'available'))" class="options">
                <label v-if="scaffold(row)" class="check"><Checkbox v-model="row.skills" :disabled="busy" />安装对应技能</label>
                <label v-if="!channel && engine === 'available'" class="check"><Checkbox v-model="row.commit" :disabled="busy" />仅在本地提交本次生成的文件</label>
              </div>
              <p v-else-if="row.mode === 'git'" class="hint">仅准备本地 Git 基线，不生成源码或安装资源。</p>
            </template>
          </div>
        </section>
        <div v-if="channel" class="options preferences">
          <label class="check"><Checkbox v-model="local" />核实并保存本机绑定</label>
          <label v-if="rows.some(row=>row.mode==='reuse')" class="check"><Checkbox v-model="fill" />仅补复用工程缺失资料与占位标题</label>
        </div>
      </fieldset></div>
      <PreparationGuide v-if="channel" :title="product" :items="guide" :scope="scope" @inspect="focusTarget"/>
    </div>
    <p v-if="error || issue" role="alert" class="prepare-error"><CircleAlert :size="16" />{{ error || issue }}</p>
    <p v-else-if="engine === 'missing'" class="engine-hint" role="status">无法读取 CLI，请核对安装后重试，也可复用 Git 工程{{ channel ? '。' : '或仅初始化 Git。' }}</p>
    <p v-else-if="missingSeven" role="alert" class="prepare-error">当前 CLI 不支持七模块 DDD，请升级或主动改选六模块、MVC。</p>
    <p v-else-if="engine === 'legacy'" class="engine-hint" role="status">当前 CLI 无法在已有目录生成应用或提交生成文件。请指定新目录、仅安装工程资源或升级 CLI。</p>
    <div class="prepare-actions">
      <span v-if="engine === 'loading'" class="hint" role="status">正在核对 CLI…</span>
      <span v-else class="hint">{{ channel ? included + ' 个工程 · 1 个产品 Home' : '预览不会写入工程目录' }}</span>
      <Button type="button" variant="outline" size="sm" @click="emit('close')">取消</Button>
      <Button type="submit" :disabled="busy || paths.blocked || unsupported || engine === 'loading'" size="sm">
        {{ props.busy ? '正在预览…' : '预览工程变更' }}<ArrowRight />
      </Button>
    </div>
  </form>
</template>

<style scoped>
.preparation-form { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.form-scroll { min-height: 0; overflow: auto; overscroll-behavior: contain; }
.form-column{padding: 0 var(--prep-inset);min-width:0;container-type:inline-size;}
fieldset { padding: 0; border: 0; min-width: 0; margin: 0; }
.current-target, .basics { padding: 12px 0; }
.additional summary{ cursor:pointer; color:var(--yss-color-primary-control); }
.additional summary span {margin-left:10px;color:var(--brand-color-text-secondary);}
.additional .fields {margin-top:8px;}
.preferences {padding:10px 0;border-top:1px solid var(--yss-colors-border);}
.current-target { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.current-target span, .hint, .engine-hint, .path-label { color: var(--brand-color-text-secondary); }
.engine-hint { padding: 8px var(--prep-inset); border-top: 1px solid var(--yss-colors-border); }
.path-label { display: flex; width: 100%; gap: 7px; align-items: center; }
.path-label svg { flex: none; }
.fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr); gap: 10px; }
.product { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.7fr); }
.java { grid-template-columns: minmax(0, 1fr) minmax(0, 1.55fr); }
.java .recipe { grid-column: auto; }
.recipe { grid-column: 1/-1; }
.fields label { display: grid; min-width: 0; grid-template-columns: minmax(0,1fr); gap: 4px; font-weight: 500; }
.target { display: grid; grid-template-columns: 116px minmax(0,1fr); gap: 12px; border-top: 1px solid var(--yss-colors-border); padding: 11px 0; }
.project-role { align-self: start; min-height: 30px; }
.settings { display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; }
.picker, .modes, .options, .check, .map-key { display: flex; align-items: center; gap: 8px; min-width: 0; }
.picker { align-items: end; }
.picker > :first-child { min-width: 0; flex: 1; }
.picker :deep([data-slot=button]) { height: 30px; }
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
