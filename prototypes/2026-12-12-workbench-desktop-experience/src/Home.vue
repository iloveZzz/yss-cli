<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, ChevronRight, RefreshCw, Folders } from '@lucide/vue'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import RailIcon from '@/components/WorkbenchRailIcon.vue'
import PageHead from './PageHead.vue'
import Status from './Status.vue'
import SpecTable from './SpecTable.vue'
import SectionTabs from './SectionTabs.vue'
import {
  activeProject,
  busy,
  filters,
  go,
  groups,
  list,
  projects,
  readAt,
  recentJobs,
  refresh,
  reminders,
  scoped,
  specs,
} from './state'

const tasks = computed(() => scoped.value.filter((s) => reminders[s.category] === filters.home))
const progress = computed(() =>
  scoped.value.filter((s) => groups[s.group] === filters.progress && s.progress !== 100),
)
const pending = computed(() => recentJobs.value.filter((j) => !['已完成', '已接收'].includes(j.status)))
</script>
<template>
  <PageHead :sub="(activeProject?.name || '全部工程') + '　·　最近读取 ' + readAt">
    <Button variant="outline" :disabled="busy" @click="refresh"
      ><RefreshCw :class="{ spin: busy }" />{{ busy ? '读取中' : '刷新' }}</Button
    >
    <Button variant="outline" @click="go('projects', -1, '', -1)"><Folders />工程管理</Button>
    <Button @click="list()">{{ activeProject ? '工程 Spec' : '全部 Spec' }}<ArrowRight /></Button>
  </PageHead>
  <div class="home-grid">
    <Card class="panel home-task">
      <header>
        <RailIcon name="specs" />
        <h2>需要你处理</h2>
        <Button variant="link" @click="list('', filters.home)">查看列表<ArrowRight /></Button>
      </header>
      <SectionTabs
        v-model="filters.home"
        label="待办类型"
        :labels="reminders"
        :counts="reminders.map((_, i) => scoped.filter((s) => s.category === i).length)"
      />
      <div class="rows">
        <Button
          v-for="s in tasks.slice(0, 5)"
          :id="'question-' + s.id"
          :key="s.id"
          variant="ghost"
          class="record"
          @click="go('specs', s.id, '待确认事项')"
        >
          <img :src="projects[s.project].icon" alt="" />
          <span
            ><strong>{{ s.question }}</strong
            ><small>{{ s.title }}　·　{{ projects[s.project].name }}</small></span
          >
          <Status v-if="s.group === 1" value="阻塞" /><ChevronRight />
        </Button>
        <p v-if="!tasks.length" class="blank">暂无「{{ filters.home }}」事项</p>
      </div>
    </Card>
    <Card class="panel running">
      <header>
        <RailIcon name="terminal" />
        <h2>执行与待处理</h2>
        <Button variant="link" @click="go('jobs')">执行记录<ArrowRight /></Button>
      </header>
      <div class="rows">
        <Button
          v-for="job in pending"
          :key="job.id"
          variant="ghost"
          class="record"
          :id="'job-' + job.id"
          @click="go('jobs', job.id)"
        >
          <span
            ><strong>{{ job.name }}</strong
            ><small>{{ job.host }}　·　{{ specs[job.spec].title }}</small></span
          >
          <Status :value="job.status" /><ChevronRight
        /></Button>
        <p v-if="!pending.length" class="blank">没有待处理的执行</p>
      </div>
    </Card>
    <Card class="panel">
      <header>
        <RailIcon name="projects" />
        <h2>Spec 推进</h2>
        <Button variant="link" @click="list(filters.progress)">查看筛选列表<ArrowRight /></Button>
      </header>
      <SectionTabs
        v-model="filters.progress"
        label="Spec 推进范围"
        :labels="groups"
        :counts="groups.map((_, i) => scoped.filter((s) => s.group === i && s.progress !== 100).length)"
      />
      <SpecTable :items="progress.slice(0, 5)" compact />
    </Card>
    <Card class="panel recent">
      <header>
        <RailIcon name="wiki" />
        <h2>最近更新的规格</h2>
        <Button variant="link" @click="list()">全部<ArrowRight /></Button>
      </header>
      <div class="rows">
        <Button
          v-for="s in scoped.slice(0, 5)"
          :key="s.id"
          class="record"
          variant="ghost"
          :id="'recent-' + s.id"
          @click="go('specs', s.id)"
        >
          <img :src="projects[s.project].icon" alt="" /><span
            ><strong>{{ s.title }}</strong
            ><small>{{ projects[s.project].name }}</small></span
          ><time>{{ s.time }}</time>
        </Button>
        <p v-if="!scoped.length" class="blank">暂无更新</p>
      </div>
    </Card>
  </div>
</template>
