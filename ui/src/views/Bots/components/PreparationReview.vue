<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Check, ChevronDown, GitCommitHorizontal, Map as MapIcon, Search } from '@lucide/vue'
import { Spinner } from '@/components/ui/spinner'
import { Input } from '@/components/ui/input'
import type { ProjectPreparation } from '@/services/workbench-bots'
import PreparationRole from './PreparationRole.vue'
import { homeRoles, roleLabel } from './preparation-project'

const { plan, channel, processing } = defineProps<{ plan: ProjectPreparation; channel: boolean; processing: boolean }>()
const filesOpen = reactive<Record<string, boolean>>({})
const stages = { scaffold: '生成应用', skills: '安装技能', git: '核验 Git', resources: '安装资源', ready: '已就绪' }
const operations = {
  init: '安装 YSS 工程资源', attach: '接入 YSS 工程资源', reuse: '沿用已有工程', git: '仅初始化 Git',
  scaffoldDdd: '生成 DDD 应用', scaffoldMvc: '生成 MVC 应用', scaffoldFrontend: '生成 Vue 3 应用',
}
const omitted = computed(() => channel
  ? homeRoles.filter(role => !plan.entries.some(entry => entry.role === role)) : [])
const filters = reactive<Record<string, string>>({})
const entries = computed(() => plan.entries.map(entry => {
  const target = plan.input.targets.find(t => t.role === entry.role)
  const query = filters[entry.role]?.trim().toLowerCase()
  const matches = filesOpen[entry.role] && entry.files
    ? query ? entry.files.filter(path => path.toLowerCase().includes(query)) : entry.files : []
  return { ...entry, target, matches }
}))
const completed = computed(() => entries.value.filter(e => e.done).length)
const activeRole = computed(() => entries.value.find(e => !e.done)?.role)
const pendingCommit = computed(() => entries.value.some(e => e.target?.commit && !e.commitSha))
const localFiles = computed(() => entries.value.some(e => e.target?.kind === 'new' && !e.target.commit))
</script>

<template>
  <div class="review">
    <div class="overview" role="status">
      <strong>{{ plan.input.name }}</strong>
      <span v-if="plan.status === 'preview'">{{ entries.length }} 个工程待确认</span>
      <span v-else-if="plan.status === 'blocked'">准备受阻</span>
      <span v-else-if="processing && completed === entries.length">{{ pendingCommit ? '处理登记与本地提交' : '核对工程登记' }}</span>
      <span v-else>工程就绪 {{ completed }} / {{ entries.length }}</span>
    </div>
    <section v-for="entry in entries" :key="entry.role" class="entry">
      <PreparationRole :role="entry.role" :channel="channel" />
      <div class="entry-content">
        <div class="description">
          <strong>{{ operations[entry.operation] }}</strong>
          <span v-if="entry.count">{{ entry.count.toLocaleString() }} 个文件</span>
          <span v-if="entry.done && entry.target?.commit && !entry.commitSha" class="stage">待提交</span>
          <span v-else-if="entry.done" class="stage ready"><Check :size="14" />已就绪</span>
          <span v-else-if="processing && entry.stage && activeRole === entry.role" class="stage"><Spinner />{{ stages[entry.stage] }}</span>
          <span v-else-if="channel" class="map-key">地图标识 {{ entry.entryId }}</span>
        </div>
        <div class="path">{{ entry.rootPath }}</div>
        <div class="description facts">
          <span v-if="entry.originalHead">原 HEAD <code>{{ entry.originalHead }}</code></span>
          <span v-if="entry.operation.startsWith('scaffold')">{{ entry.installSkills ? '安装对应技能' : '不安装技能' }}
            <template v-if="entry.skillCount !== undefined"> · {{ entry.skillCount.toLocaleString() }} 个文件</template>
          </span>
          <span v-if="entry.commitSha" :title="entry.commitSha"><GitCommitHorizontal :size="14" />已在本地提交 <code>{{ entry.commitSha.slice(0, 10) }}</code></span>
          <span v-else-if="entry.target?.commit"><GitCommitHorizontal :size="14" />本地提交生成文件</span>
          <span v-else-if="entry.target?.kind === 'new'">{{ entry.uncommitted ? '生成文件尚未提交' : '不提交生成文件' }}</span>
          <button v-if="entry.files?.length" type="button" class="disclose" :aria-expanded="!!filesOpen[entry.role]"
            :aria-label="roleLabel[entry.role] + '文件清单'" @click="filesOpen[entry.role] = !filesOpen[entry.role]">
            {{ filesOpen[entry.role] ? '收起清单' : '查看文件清单' }}<ChevronDown :size="14" />
          </button>
        </div>
        <div v-if="filesOpen[entry.role] && entry.files?.length" class="files">
          <div class="lookup">
            <Search :size="14" />
            <Input v-model="filters[entry.role]" :aria-label="'筛选' + roleLabel[entry.role] + '文件'" type="search" placeholder="按文件名或路径筛选" />
            <span>{{ entry.matches.length }} / {{ entry.files.length }}</span>
          </div>
          <div class="file-list" tabindex="0" role="region" :aria-label="roleLabel[entry.role] + '文件路径'">
            <p v-for="file in entry.matches" :key="file">{{ file }}</p>
            <p v-if="!entry.matches.length">没有匹配的文件</p>
          </div>
        </div>
      </div>
    </section>
    <div class="notes">
      <p v-if="omitted.length">{{ omitted.map(role => roleLabel[role]).join('、') }}未分配工程，成员只读。</p>
      <p v-if="plan.mapFile" class="map"><MapIcon :size="15" />{{ plan.createMap ? '新建' : '复用' }} Home 地图 {{ plan.mapFile }}
        <span v-if="plan.directories?.length">在 Spec 补建 {{ plan.directories.join('、') }}</span>
      </p>
      <p v-if="plan.status === 'preview' && plan.input.targets.some(t => t.kind !== 'reuse')">
        缺少 Git 基线时将建立首次空提交。<template v-if="localFiles">未提交的生成文件仅在当前工作区可用，隔离任务暂时无法使用。</template>
      </p>
      <p v-if="plan.status === 'preview'">
        {{ plan.proposal ? '确认后准备工程并恢复提案配置。创建前需重新核对技能与权限。' : '保存为提案只记录工程和创建配置，不写入工程目录。' }}
      </p>
      <p v-if="plan.status === 'confirmSkills'" role="status">应用已生成，请核对最新技能变更并确认安装。</p>
      <p v-if="processing" role="status">正在处理本机操作。关闭后可从同一场景继续。</p>
      <p v-if="plan.recovery?.transactionId">将回滚 {{ roleLabel[plan.recovery.role] }} 未完成事务
        {{ plan.recovery.transactionId }} 的 {{ plan.recovery.operations }} 项操作。遇到冲突会保留现场并停止。
      </p>
    </div>
  </div>
</template>

<style scoped>
.review { container-type: inline-size; }
.overview, .description, .facts span, .disclose, .map, .stage, .lookup { display: flex; align-items: center; gap: 5px; }
.overview { justify-content: space-between; padding: 14px 0; font-variant-numeric: tabular-nums; }
.overview strong { font-size: 14px; font-weight: 600; }
.overview > span { flex: none; color: var(--brand-color-text-secondary); }
.entry { display: grid; grid-template-columns: 116px minmax(0,1fr); align-items: start; gap: 12px; padding: 14px 0; border-top: 1px solid var(--yss-colors-border); }
.entry-content { display: grid; gap: 6px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.description, .map { gap: 5px 10px; flex-wrap: wrap; }
.description strong { font-weight: 550; font-size: 13px; color: var(--brand-color-text); }
.description, .path, .notes { color: var(--brand-color-text-secondary); }
.stage, .map-key, .disclose { margin-left: auto; }
.stage, .disclose { color: var(--yss-color-primary-control-hover); }
.ready { color: #08765c; }
.disclose { padding: 2px 0; min-height: 24px; }
.disclose:hover { text-decoration: underline; text-underline-offset: 3px; }
.disclose[aria-expanded="true"] svg { transform: rotate(180deg); }
.files { padding: 8px; border-radius: 8px; background-color: var(--brand-color-bg-layout); }
.lookup { margin-bottom: 6px; }
.lookup > :not(input) { flex: none; }
.file-list { max-height: min(180px, 27dvh); overflow: auto; }
.file-list p { padding-block: 3px; }
.notes:not(:empty) { border-top: 1px solid var(--yss-colors-border); padding-block: 14px; display: grid; gap: 5px; }
.map { color: var(--brand-color-text); }
.map span { color: var(--brand-color-text-secondary); }
@container (max-width: 582px) {
  .entry { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .disclose { margin-left: 0; }
}
@media (pointer: coarse), (max-width: 580px) {
  .disclose { min-height: 38px; }
}
</style>
