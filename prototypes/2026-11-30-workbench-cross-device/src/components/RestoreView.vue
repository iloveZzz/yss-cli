<script setup lang="ts">
import { Archive, ArrowDownToLine, ArrowRight, Check, CircleAlert, FolderGit2, FolderOpen, HardDrive, ShieldCheck } from '@lucide/vue'
import { computed, nextTick, reactive, shallowRef } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { demo, olderBackend, projects, type ProjectId, type RestoredWorkspace } from '@/demo'

const emit = defineEmits<{ open: [workspace: RestoredWorkspace] }>()

type RestoreCase = 'normal' | 'legacy' | 'invalid' | 'archiveChanged' | 'targetTaken'

const archiveModes: { value: RestoreCase; label: string }[] = [
  { value: 'normal', label: '归档可用' },
  { value: 'legacy', label: '旧归档缺少仓库身份' },
  { value: 'invalid', label: '归档校验失败' },
  { value: 'archiveChanged', label: '归档在提交前变化' },
  { value: 'targetTaken', label: '目标目录在提交前被占用' },
]
const scenario = shallowRef<RestoreCase>('normal')
const archive = shallowRef<string>(demo.archivePath)
const target = shallowRef<string>(demo.target)
const mapping = reactive<Record<ProjectId, string>>({ spec: '', backend: '' })
const errors = reactive({ archive: '', spec: '', backend: '', target: '' })
const prechecked = shallowRef(false)
const legacy = shallowRef(false)
const legacyAdopted = shallowRef(false)
const mapped = shallowRef(false)
const completed = shallowRef<RestoredWorkspace | null>(null)
const takenTarget = shallowRef('')
const status = shallowRef('')
const failure = shallowRef('')

function normalize(value: string) {
  return value.trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
}

const older = computed(() => normalize(mapping.backend) === normalize(olderBackend))

function changeScenario(value: unknown) {
  const mode = archiveModes.find((item) => item.value === value)
  if (!mode) return
  scenario.value = mode.value
  if (mode.value === 'legacy' || mode.value === 'invalid' || legacy.value) resetPreview()
}

function resetPreview() {
  prechecked.value = false
  mapped.value = false
  legacyAdopted.value = false
  status.value = ''
  failure.value = ''
  errors.archive = ''
}

function inspect() {
  resetPreview()
  if (normalize(archive.value) !== normalize(demo.archivePath) || scenario.value === 'invalid') {
    errors.archive = scenario.value === 'invalid'
      ? '归档完整性校验失败，请重新选择可用归档。'
      : '无法读取此归档。原型可使用示例归档路径。'
    focusField('archive-path')
    return
  }
  legacy.value = scenario.value === 'legacy'
  prechecked.value = true
  status.value = '归档预检完成。请核对每个工程的本机目录。'
}

function editMapping(field: ProjectId | 'target') {
  mapped.value = false
  if (field !== 'target') legacyAdopted.value = false
  errors[field] = ''
  status.value = ''
  failure.value = ''
}

function fillPath(project: (typeof projects)[number]) {
  mapping[project.id] = project.path
  editMapping(project.id)
}

function validateMappings() {
  for (const project of projects) {
    const path = normalize(mapping[project.id])
    const matches = path === normalize(project.path) || (project.id === 'backend' && older.value)
    errors[project.id] = path ? (matches ? '' : `目录不可用或仓库身份与 ${project.repository} 不匹配。`) : '请选择此工程的本机目录。'
  }
  if (mapping.spec.trim() && normalize(mapping.spec) === normalize(mapping.backend)) {
    errors.backend = '此目录已映射给另一工程，请选择独立目录。'
  }
  const destination = normalize(target.value)
  const insideProjects = [mapping.spec, mapping.backend].some((path) => {
    const root = normalize(path)
    return root && (destination === root || destination.startsWith(`${root}\\`))
  })
  if (!/^[a-z]:\\.+/.test(destination) || insideProjects) {
    errors.target = '请输入位于工程之外的 Windows 绝对目录。'
  } else if (destination === normalize(demo.occupiedTarget) || destination === takenTarget.value) {
    errors.target = '目标目录已有文件，请选择新的或空目录。'
  } else {
    errors.target = ''
  }
  mapped.value = !errors.spec && !errors.backend && !errors.target && (!legacy.value || legacyAdopted.value)
  status.value = mapped.value ? '目录核对通过。当前工作台将继续使用原数据目录。' : ''
  failure.value = legacy.value && !legacyAdopted.value ? '请核对旧归档的工程目录及主 Spec 位置。' : ''
  return mapped.value
}

function focusField(id: string) {
  void nextTick(() => document.getElementById(id)?.focus())
}

function checkMappings() {
  if (validateMappings()) return
  if (errors.spec) focusField('map-spec')
  else if (errors.backend) focusField('map-backend')
  else if (errors.target) focusField('target-path')
}

function restore() {
  if (!prechecked.value || !mapped.value || completed.value) return
  if (scenario.value === 'archiveChanged') {
    scenario.value = 'normal'
    resetPreview()
    failure.value = '归档在预检后发生变化。已保留所填目录，请重新预检归档。'
    focusField('archive-path')
    return
  }
  if (scenario.value === 'targetTaken') {
    scenario.value = 'normal'
    mapped.value = false
    takenTarget.value = normalize(target.value)
    errors.target = '目标目录在恢复前被占用。已有文件已保留，请选择新目录。'
    failure.value = '本次恢复未完成。原归档及所填工程映射仍可使用。'
    status.value = ''
    focusField('target-path')
    return
  }
  if (!validateMappings()) return
  completed.value = { directory: target.value.trim(), backendPath: mapping.backend.trim(), olderCheckout: older.value }
  status.value = '恢复完成。可打开新目录查看原 Spec。'
  focusField('restore-complete')
}

function cancel() {
  resetPreview()
  mapping.spec = ''
  mapping.backend = ''
  target.value = demo.target
  errors.spec = ''
  errors.backend = ''
  errors.target = ''
  status.value = '本次恢复已取消。'
  focusField('archive-path')
}
</script>

<template>
  <header class="page-header">
    <div>
      <p class="breadcrumb">本机设置 <span>/</span> 备份与恢复</p>
      <h1>从归档恢复</h1>
      <p class="page-description">将 Mac 的 Spec、目标及确认历史恢复到 Windows，逐项核对本机工程目录。</p>
    </div>
    <Badge variant="outline" class="device-tag"><HardDrive aria-hidden="true" /> Windows</Badge>
  </header>

  <div class="task-grid restore-grid">
    <div class="main-stack">
      <section v-if="completed" class="panel complete-panel" aria-labelledby="restore-complete">
        <div class="status-icon positive"><Check aria-hidden="true" /></div>
        <h2 id="restore-complete" tabindex="-1">恢复完成</h2>
        <p>已恢复 2 个工程、1 份 Spec 和原有阶段记录。</p>
        <dl class="details-list">
          <div><dt>恢复目录</dt><dd><code>{{ completed.directory }}</code></dd></div>
          <div><dt>原 Spec</dt><dd>{{ demo.specTitle }} <code>{{ demo.specId }}</code></dd></div>
          <div><dt>目标版本</dt><dd><code>{{ demo.round }}</code></dd></div>
        </dl>
        <Button type="button" class="control" @click="emit('open', completed)">打开恢复后的工作台 <ArrowRight aria-hidden="true" /></Button>
      </section>

      <template v-else>
        <section class="panel" aria-labelledby="archive-heading">
          <div class="section-heading">
            <div class="section-icon"><Archive aria-hidden="true" /></div>
            <div><h2 id="archive-heading">备份归档</h2><p>选择从 Mac 工作台创建的一致备份。</p></div>
            <Badge v-if="prechecked" class="state-good" variant="secondary">已预检</Badge>
          </div>
          <form class="field-stack" @submit.prevent="inspect">
            <Label for="archive-path">归档绝对路径</Label>
            <div class="field-action">
              <Input id="archive-path" v-model="archive" class="control path-input" :aria-invalid="!!errors.archive" :aria-describedby="errors.archive ? 'archive-error' : undefined" spellcheck="false" @update:model-value="resetPreview" />
              <Button type="submit" :variant="prechecked ? 'outline' : 'default'" class="control"><ShieldCheck aria-hidden="true" /> {{ prechecked ? '重新预检' : '预检归档' }}</Button>
            </div>
            <p v-if="errors.archive" id="archive-error" class="field-error" role="alert">{{ errors.archive }}</p>
          </form>
          <div v-if="prechecked" class="archive-caption"><span>来自 Mac</span><span>2026-11-30</span><span>2 个工程</span><span>1 份 Spec</span></div>
        </section>

        <section v-if="prechecked" class="panel" aria-labelledby="mapping-heading">
          <div class="section-heading">
            <div class="section-icon"><FolderGit2 aria-hidden="true" /></div>
            <div><h2 id="mapping-heading">工程目录映射</h2><p>为归档中的工程逐项选择 Windows 检出。</p></div>
            <Badge v-if="mapped" class="state-good" variant="secondary">已核对</Badge>
          </div>
          <div v-if="legacy" class="message attention" role="status"><CircleAlert aria-hidden="true" /> <span>旧归档缺少仓库身份。请核对工程及主 Spec 位置后采用所选目录。</span></div>
          <ul class="mapping-list">
            <li v-for="project in projects" :key="project.id" class="mapping-row">
              <div class="mapping-source"><strong>{{ project.name }}</strong><span>{{ legacy ? '仓库身份未记录' : project.repository }}</span><code>{{ project.source }}</code></div>
              <div class="field-stack">
                <Label :for="`map-${project.id}`">{{ project.name }} 的本机目录</Label>
                <div class="field-action">
                  <Input :id="`map-${project.id}`" v-model="mapping[project.id]" class="control path-input" :placeholder="project.path" spellcheck="false" :aria-invalid="!!errors[project.id]" :aria-describedby="errors[project.id] ? `map-error-${project.id}` : undefined" @update:model-value="editMapping(project.id)" />
                  <Button type="button" variant="outline" class="control compact" :aria-label="`采用 ${project.name} 示例目录`" @click="fillPath(project)"><FolderOpen aria-hidden="true" /> 采用示例</Button>
                </div>
                <p v-if="errors[project.id]" :id="`map-error-${project.id}`" class="field-error" role="alert">{{ errors[project.id] }}</p>
                <p v-else-if="project.id === 'backend' && older" class="note">当前为旧检出 {{ demo.oldCheckout }}。可恢复，实施证据需重新核实。</p>
              </div>
            </li>
          </ul>
          <div v-if="legacy" class="action-row">
            <Button type="button" variant="outline" class="control" :aria-pressed="legacyAdopted" @click="legacyAdopted = !legacyAdopted; mapped = false">{{ legacyAdopted ? '已核对旧归档目录' : '确认旧归档目录归属' }}</Button>
          </div>
        </section>

        <section v-if="prechecked" class="panel" aria-labelledby="target-heading">
          <div class="section-heading">
            <div class="section-icon"><HardDrive aria-hidden="true" /></div>
            <div><h2 id="target-heading">恢复目标</h2><p>使用工程之外的新目录或空目录。</p></div>
          </div>
          <div class="field-stack">
            <Label for="target-path">新的数据目录</Label>
            <Input id="target-path" v-model="target" class="control path-input" spellcheck="false" :aria-invalid="!!errors.target" :aria-describedby="errors.target ? 'target-error' : undefined" @update:model-value="editMapping('target')" />
            <p v-if="errors.target" id="target-error" class="field-error" role="alert">{{ errors.target }}</p>
          </div>
          <div class="action-row actions-end">
            <Button type="button" class="control" variant="ghost" @click="cancel">取消本次恢复</Button>
            <Button type="button" class="control" :variant="mapped ? 'outline' : 'default'" @click="checkMappings">核对目录</Button>
            <Button v-if="mapped" type="button" class="control" @click="restore"><ArrowDownToLine aria-hidden="true" /> 校验并恢复</Button>
          </div>
        </section>
      </template>

      <div v-if="failure" class="message error" role="alert"><CircleAlert aria-hidden="true" /><span>{{ failure }}</span></div>
      <p v-if="status" class="page-status" role="status">{{ status }}</p>
    </div>

    <aside class="support-stack" aria-label="恢复上下文">
      <section class="panel support-panel">
        <h2>恢复内容</h2>
        <ul class="check-list">
          <li><Check aria-hidden="true" /> 原 Spec ID 与各轮目标</li>
          <li><Check aria-hidden="true" /> 进展、证据及人工决定</li>
          <li><Check aria-hidden="true" /> 问题答复和历史记录</li>
        </ul>
        <p class="note">现用数据目录独立保存。打开恢复目录后按当前检出核验证据。</p>
      </section>
      <section class="panel support-panel scenario-panel" v-if="!completed">
        <Label for="restore-scenario">原型中的归档条件</Label>
        <Select :model-value="scenario" @update:model-value="changeScenario">
          <SelectTrigger id="restore-scenario" class="control scenario-select"><SelectValue /></SelectTrigger>
          <SelectContent position="popper"><SelectItem v-for="mode in archiveModes" :key="mode.value" :value="mode.value">{{ mode.label }}</SelectItem></SelectContent>
        </Select>
      </section>
    </aside>
  </div>
</template>
