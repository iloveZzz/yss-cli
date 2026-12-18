<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  BookOpen,
  Boxes,
  Monitor,
  FolderTree,
  LaptopMinimal,
  ShieldCheck,
  GitBranch,
  GitCommitHorizontal,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronRight,
  ChevronDown,
  CircleCheck,
  LoaderCircle,
  CircleAlert,
  Check,
  Hammer,
  Info,
  Clock3,
  LockKeyhole,
  Lightbulb,
  Network,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  active,
  newRepos,
  items,
  choices,
  labels,
  repoName,
  mapping,
  paths,
  legacy,
  reuse,
  skip,
  ddd,
  backendRecipe,
  skills,
  scope,
  domain,
  team,
  base,
  group,
  version,
  isNewJava,
  validation,
  toCommit,
  commits,
  step,
  stage,
  paused,
  resumed,
  canInterrupt,
  waitReceipt,
  unknown,
} from './model'
import ProjectGuide from './ProjectGuide.vue'
import './preview.css'

defineProps<{ title: string; docs: string[] }>()
const icons = [BookOpen, Boxes, Monitor, FolderTree, LaptopMinimal, ShieldCheck, GitBranch]
const preparing = computed(() => step.value === 2)
// Commit and build selections belong to the controls until preparation starts.
const rows = computed(() => items.value.filter((row) => preparing.value || row.role < 5))
const expanded = ref<number[]>([])
const allOpen = computed(() => rows.value.every((r) => expanded.value.includes(r.role)))
const selectable = computed(() => !preparing.value && newRepos.value.length > 0)
const applications = computed(() => newRepos.value.filter((i) => i !== 0))
const reused = computed(() => active.value.length - newRepos.value.length)
const omitted = computed(() => labels.filter((_, i) => choices.value[i] === skip))
const gitHint = computed(() => {
  if (!newRepos.value.length) return '复用已有 Git 历史，不提交任何文件。'
  const count = toCommit.value.length
  if (!count) return '新仓默认只做空提交。勾选后，生成的共享文件会提交到本地 Git。'
  return (
    count + ' 个仓提交生成文件，不含个人绑定。' + (count < newRepos.value.length ? '其余新仓仅做空提交。' : '')
  )
})
const countSummary = computed(() =>
  [
    newRepos.value.length ? '新建 ' + newRepos.value.length + ' 个工程' : '',
    reused.value ? '复用 ' + reused.value + ' 个工程' : '',
  ]
    .filter(Boolean)
    .join(' · '),
)
function summary(i: number) {
  if (i === 3)
    return legacy.value
      ? '保留 mobile、原地图及范围主规格'
      : choices.value[0] === reuse
        ? '保留原地图和已有 Wiki'
        : '仓库地图、Wiki 与决策目录'
  if (i === 4) return legacy.value ? '仅补缺少的个人绑定' : '个人路径仅存本机'
  if (i === 5) return '本地依赖 · 不启动服务'
  if (i === 6) return '只提交选中的共享文件'
  if (choices.value[i] === reuse)
    return legacy.value
      ? ['保留已有主规格', '初始 MVC，当前七模块 DDD', '保留 Vue 应用与锁文件'][i]
      : '仅登记和绑定'
  if (i === 0) return scope.value.trim() ? '范围已填写 · 含技能' : '范围待定义 · 含技能'
  if (i === 1 && paused.value) return unknown.value ? '技能安装待核对' : '技能待补装'
  if (i === 1 && choices.value[i] === ddd) return 'ACL 空骨架' + (skills.value[i] ? ' · 含技能' : ' · 不含技能')
  return (i === 1 ? choices.value[i] : 'Vue 3') + ' · ' + (skills.value[i] ? '含技能' : '不含技能')
}
function setExpanded(i: number, value: boolean) {
  expanded.value = expanded.value.filter((id) => id !== i)
  if (value) expanded.value.push(i)
}
function viewGuide() {
  const figure = document.getElementById('project-relation')
  figure?.scrollIntoView({ block: 'start' })
  figure?.querySelector<HTMLElement>('.graph-node.root')?.focus({ preventScroll: true })
}
function inspect(i: number) {
  setExpanded(i, true)
  requestAnimationFrame(() => {
    const trigger = document.getElementById('change-' + i)
    trigger?.focus({ preventScroll: true })
    trigger?.closest('[data-slot="collapsible"]')?.scrollIntoView({ block: 'nearest' })
  })
}
</script>
<template>
  <article class="preview-sheet">
    <div class="preview-heading">
      <h1 tabindex="-1" id="title">{{ title }}</h1>
      <span>{{ countSummary }}</span>
      <Button variant="ghost" class="expand-all view-guide" aria-controls="project-relation" @click="viewGuide">
        <Network />
        工程关系图
      </Button>
      <Button variant="ghost" class="expand-all" @click="expanded = allOpen ? [] : rows.map((r) => r.role)">
        <ChevronsDownUp v-if="allOpen" />
        <ChevronsUpDown v-else />
        {{ allOpen ? '收起全部' : '展开全部' }}
      </Button>
    </div>
    <p v-if="paused" class="warn" role="alert">
      <CircleAlert />
      {{
        unknown
          ? '后端源码已生成，技能安装回执尚未返回。请先核对原任务。'
          : '后端源码已生成，技能安装中断。已核对原回执，可从技能安装继续。'
      }}
    </p>
    <div
      v-if="preparing"
      class="meter"
      role="progressbar"
      aria-label="工程准备进度"
      aria-valuemin="0"
      :aria-valuemax="items.length"
      :aria-valuenow="stage"
    >
      <div :style="{ width: (100 * stage) / items.length + '%' }"></div>
    </div>
    <div class="table-head" :class="{ compact: !selectable && !preparing }">
      <span>工程与目标目录</span>
      <span>主要变更</span>
      <span v-if="selectable">
        <GitCommitHorizontal />
        本地提交
      </span>
      <span v-else-if="preparing">进度</span>
    </div>
    <Collapsible
      v-for="(row, index) in rows"
      :key="row.role"
      class="change"
      :class="[
        'role-' + row.role,
        { minor: row.role >= 3, compact: !preparing && (!selectable || row.role >= 3) },
      ]"
      :open="expanded.includes(row.role)"
      @update:open="setExpanded(row.role, $event)"
    >
      <div class="change-head">
        <CollapsibleTrigger as-child>
          <Button
            :id="'change-' + row.role"
            variant="ghost"
            class="change-toggle"
            :aria-label="(row.role < 3 ? repoName(row.role) : row.title) + ' 变更详情'"
            :aria-describedby="'target-description-' + row.role + ' impact-description-' + row.role"
          >
            <span class="repo-symbol"><component :is="icons[row.role]" /></span>
            <span class="repo-title" :id="'target-description-' + row.role">
              <span class="repo-heading">
                <strong>{{ row.title }}</strong>
                <span
                  class="action-kind"
                  :class="{ create: row.action === '新建', repair: row.action === '补齐' }"
                >
                  {{ row.action }}
                </span>
              </span>
              <span class="repo-path" v-if="row.role < 3">{{ paths[row.role].trim() }}</span>
            </span>
            <span class="repo-impact" :id="'impact-description-' + row.role">
              <span v-if="row.role < 3" class="role-label">
                {{
                  row.role === 0
                    ? 'Spec · 产品 Home'
                    : row.role === 1 && choices[1] === ddd
                      ? 'Java 后端 · 七模块 DDD'
                      : labels[row.role]
                }}
              </span>
              <span>{{ summary(row.role) }}</span>
            </span>
            <ChevronDown v-if="expanded.includes(row.role)" class="row-chevron" />
            <ChevronRight v-else class="row-chevron" />
          </Button>
        </CollapsibleTrigger>
        <template v-if="preparing">
          <span v-if="index < stage" class="change-state pass">
            <CircleCheck />
            已完成
          </span>
          <span v-else-if="index === stage && paused" class="change-state fail">
            {{ unknown ? '待核对' : '技能中断' }}
          </span>
          <span v-else-if="index === stage" class="change-state stat">
            <LoaderCircle class="animate-spin" />
            {{ resumed && row.role === 1 ? '补装技能' : row.action + '中' }}
          </span>
          <span v-else class="change-state">待处理</span>
        </template>
        <template v-else-if="selectable && row.role < 3">
          <Label class="commit-choice" v-if="choices[row.role] !== reuse">
            <Checkbox
              :aria-label="'提交 ' + repoName(row.role)"
              aria-describedby="git-advice"
              v-model="commits[row.role]"
            />
            <span>提交生成文件到本地 Git</span>
          </Label>
          <span v-else class="change-state">保留历史</span>
        </template>
      </div>
      <p v-if="resumed && row.role === 1" class="resume-result" role="status">
        <Check />
        {{ index === stage ? '仅补装后端技能，沿用原源码。' : '后端技能已补装，源码未重建。' }}
      </p>
      <CollapsibleContent class="change-detail">
        <template v-if="row.role < 3">
          <p>
            地图标识 {{ mapping[row.role] }} ·
            {{ choices[row.role] === reuse ? '保留 Git 历史' : '新建本地仓，无远程' }}
          </p>
          <p v-if="choices[row.role] === reuse">{{ row.note }}</p>
          <template v-else-if="row.role === 0">
            <p>{{ row.note }}</p>
            <p>
              {{ domain.trim() || '领域待补充' }} · {{ team.trim() || '规模待补充' }} ·
              {{ scope.trim() || '范围待定义' }}
            </p>
          </template>
          <template v-else-if="row.role === 1 && isNewJava">
            <p>Java 17 · Boot 4.2.0 · {{ group }} · {{ base }} · {{ version }}</p>
            <p>{{ backendRecipe.note }}</p>
            <div class="module-set">
              <span v-for="moduleName in backendRecipe.modules" :key="moduleName">{{ moduleName }}</span>
            </div>
          </template>
          <p v-else>TypeScript · Vite · 含入口、基础页面、依赖清单和锁文件。</p>
        </template>
        <template v-else>
          <p>{{ row.note }}</p>
          <p v-if="row.role === 3 && choices[0] !== reuse">
            另含 README.md、yss-project.yaml、CONTEXT.md、docs/spec/ 和 prototypes/。
          </p>
          <p v-else-if="row.role === 3 && legacy">{{ docs.join(' · ') }}</p>
        </template>
      </CollapsibleContent>
    </Collapsible>
    <p v-if="omitted.length" class="omitted">
      <LockKeyhole />
      {{ omitted.join('、') }}未分配，仅使用本次材料。
    </p>
    <div v-if="!preparing" class="preview-options">
      <div v-if="canInterrupt" class="review-option">
        <Label>
          <Checkbox v-model="waitReceipt" />
          模拟安装回执延迟
        </Label>
        <span>
          <Clock3 />
          先核对，再继续
        </span>
      </div>
      <div v-if="applications.length" class="review-option">
        <Label>
          <Checkbox v-model="validation" />
          同时构建新建应用
        </Label>
        <span>
          <Hammer />
          仅用本机依赖，不联网、不启动
        </span>
      </div>
      <div class="git-advice" id="git-advice" role="status">
        <Lightbulb v-if="newRepos.length > toCommit.length" />
        <Info v-else />
        <div>
          <p>{{ gitHint }}</p>
          <p v-if="toCommit.length < newRepos.length">隔离检出看不到未提交的生成文件。</p>
        </div>
      </div>
    </div>
  </article>
  <ProjectGuide :expanded="expanded" @inspect="inspect" />
</template>
