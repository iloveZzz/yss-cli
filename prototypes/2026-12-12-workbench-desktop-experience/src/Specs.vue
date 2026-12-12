<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, RotateCcw, BookOpen, ListFilter, CircleCheck, PenLine } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Progress } from '@/components/ui/progress'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import SingleSelect from '@/components/SingleSelect.vue'
import {
  activeProject,
  scoped,
  specs,
  view,
  filters,
  projects,
  groups,
  reminders,
  matches,
  notify,
  go,
  setTab,
  options,
} from './state'
import PageHead from './PageHead.vue'
import Status from './Status.vue'
import SectionTabs from './SectionTabs.vue'
import SearchBox from './SearchBox.vue'
import SpecTable from './SpecTable.vue'
const modes = ['Spec 列表', 'FR / AC 索引与统计', '态势问答']
const sections = ['规格', '规则与验收', '待确认事项', '生命周期', '关联资源', '研发关联', '变更历史', '设置']
const s = computed(() => specs[view.id])
const items = computed(() => {
  const data = scoped.value.filter(
    (r) =>
      matches(r.title + projects[r.project].name, filters.search) &&
      (!filters.category || reminders[r.category] === filters.category) &&
      (!filters.group || (r.progress === 100 ? '已完成' : groups[r.group]) === filters.group),
  )
  return filters.order === '最近更新' ? data : data.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
})
const mode = ref(modes[0])
const failed = ref(false)
const confirm = ref(false)
const asked = ref(false)
function reset() {
  Object.assign(filters, { group: '', category: '', search: '', order: '最近更新' })
}
watch(
  () => view.id,
  () => {
    failed.value = false
    confirm.value = false
  },
)
function answer() {
  if (!s.value.draft.trim()) {
    failed.value = true
    document.getElementById('response')?.focus()
    return
  }
  s.value.answer = s.value.draft.trim()
  s.value.draft = ''
  s.value.category = 3
  notify('答复已记录，等待回写')
}
</script>
<template>
  <template v-if="!s">
    <PageHead :sub="(activeProject?.name || '全部工程') + '　·　' + items.length + ' 个 Spec'">
      <Button variant="outline" @click="go('projects', -1, '', -1)">关联更多 Spec<ArrowRight /></Button>
    </PageHead>
    <Card class="panel">
      <SectionTabs v-model="mode" :labels="modes" label="规格视图" class="top-tabs" />
      <div class="filters spec-filters">
        <SearchBox v-model="filters.search" placeholder="搜索规格或工程" />
        <SingleSelect
          v-model="filters.category"
          aria-label="待办类型"
          :options="[{ value: '', label: '全部待办' }, ...options(reminders)]"
        />
        <SingleSelect
          v-model="filters.group"
          aria-label="进展状态"
          :options="[{ value: '', label: '全部状态' }, ...options([...groups, '已完成'])]"
        />
        <SingleSelect
          v-model="filters.order"
          aria-label="排序"
          :options="options(['最近更新', '标题顺序'])"
        />
        <Button variant="ghost" @click="reset"><RotateCcw />重置</Button>
      </div>
      <SpecTable v-if="mode === modes[0]" :items="items"
        ><Button variant="outline" @click="reset"><ListFilter />清除筛选</Button></SpecTable
      >
      <div v-else-if="mode === modes[1]" class="body-pad">
        <h2>规则与验收 · {{ items.length }} 个规格</h2>
        <div v-for="r in items" :key="r.id" class="line">
          <strong>FR-01</strong><span>{{ r.goal }}</span>
          <Button variant="link" @click="go('specs', r.id, '规则与验收')">{{ r.title }}<ArrowRight /></Button>
        </div>
      </div>
      <div v-else class="body-pad">
        <h2>当前范围的进展</h2>
        <Button variant="outline" @click="asked = true">哪些规格需要解除阻塞？</Button>
        <SpecTable v-if="asked" :items="items.filter((r) => r.group === 1)" compact />
      </div>
    </Card>
  </template>
  <template v-else>
    <PageHead
      :title="s.title"
      :sub="
        projects[s.project].name +
        (s.team ? ' · 团队规格' : '') +
        '　/　docs/spec/' +
        projects[s.project].slug +
        '-' +
        (s.id + 1) +
        '.md'
      "
      back
    >
      <Button v-if="s.category >= 0 && view.tab !== '待确认事项'" @click="setTab('待确认事项')"
        >处理待办<ArrowRight
      /></Button>
    </PageHead>
    <Card class="panel overview">
      <div class="between">
        <h2>本次目标</h2>
        <Status :value="s.progress === 100 ? '已完成' : groups[s.group]" /><small
          >最近核实　{{ s.time }}</small
        >
      </div>
      <p>{{ s.goal }}</p>
      <div v-if="s.progress" class="meter">
        <Progress :model-value="s.progress" aria-label="目标进度" />{{ s.progress }}%
      </div>
      <p v-else class="error">来源待核实，请检查工程目录。</p>
    </Card>
    <Card class="panel">
      <SectionTabs
        class="top-tabs"
        :labels="sections"
        :model-value="view.tab || sections[0]"
        label="规格内容"
        @update:model-value="setTab"
      />
      <div class="body-pad reading">
        <template v-if="view.tab === '待确认事项'">
          <div class="inline">
            <h2>{{ s.category < 0 ? '当前记录' : s.category === 4 ? '规格确认' : '待处理事项' }}</h2>
            <Status :value="s.confirmed ? '已核实' : reminders[s.category] || '没有待办'" />
          </div>
          <h3>{{ s.question }}</h3>
          <template v-if="s.category === 4">
            <p>请核对正文与关联资源，确认只针对这次查看的版本。</p>
            <Button @click="confirm = true">查看范围并确认</Button>
          </template>
          <template v-else-if="s.category === 3"
            ><p>{{ s.answer || '已记录答复，等待回写到规格正文。' }}</p></template
          >
          <template v-else-if="s.category >= 0">
            <div>
              <Label for="response">你的答复</Label>
              <Textarea
                id="response"
                v-model="s.draft"
                :aria-invalid="failed"
                :aria-describedby="failed ? 'answer-error' : undefined"
                placeholder="填写决定或补充信息…"
                @input="failed = false"
              />
            </div>
            <p v-if="failed" id="answer-error" class="error" role="alert">请填写答复后再提交</p>
            <div class="tools">
              <Button @click="answer"><PenLine />提交答复</Button>
              <Button variant="outline" @click="setTab('规格')">稍后处理</Button
              ><small v-if="s.draft">草稿已保留在当前原型</small>
            </div>
          </template>
        </template>
        <template v-else-if="view.tab === '生命周期'">
          <h2>本次目标进度</h2>
          <div
            v-for="(step, i) in ['范围与目标', '规则与验收', '交付核对', '验收结果']"
            :key="step"
            class="line"
          >
            {{ step }}<Status :value="s.progress >= (i + 1) * 25 ? '已核实' : '待核实'" />
          </div>
        </template>
        <template v-else-if="view.tab === '关联资源'"
          ><h2>工程知识库</h2>
          <Button variant="outline" @click="go('wiki', s.project, '', s.project)"
            ><BookOpen />{{ projects[s.project].name }}</Button
          ></template
        >
        <template v-else-if="view.tab === '研发关联'"
          ><h2>工程研发记录</h2>
          <Button variant="outline" @click="go('issues', -1, '', s.project)">查看 Issues<ArrowRight /></Button
        ></template>
        <template v-else-if="view.tab === '变更历史'"
          ><h2>最近变更</h2>
          <p>{{ s.time }}　更新目标和关联资料</p>
          <p>周三　登记规格</p></template
        >
        <template v-else-if="view.tab === '设置'"
          ><h2>关联设置</h2>
          <p>{{ projects[s.project].root }}　·　{{ projects[s.project].branch }}</p>
          <Button variant="outline" @click="go('projects', s.project, '', s.project)"
            >查看工程</Button
          ></template
        >
        <template v-else>
          <h2>{{ view.tab === '规则与验收' ? 'FR-01　' : '1. ' }}{{ s.title }}</h2>
          <p>{{ s.goal }}</p>
          <h3>{{ view.tab === '规则与验收' ? 'AC-01　验收场景' : '2. 操作结果' }}</h3>
          <p>
            {{
              s.id === 0
                ? '选择联系人后指定新负责人。提交前展示分配范围，处理完成后显示成功数量和失败原因，保留无法处理的联系人。'
                : '在所选工程内展示处理范围与结果。来源不可用时保留上次读取的内容，并标明最近核实时间。'
            }}
          </p>
          <div class="callout">{{ s.question }}</div>
        </template>
      </div>
    </Card>
    <Dialog v-model:open="confirm"
      ><DialogContent class="popup"
        ><DialogTitle>确认当前版本</DialogTitle>
        <DialogDescription>核对《{{ s.title }}》的正文与关联资源。仅在原型中记录确认。</DialogDescription>
        <div class="tools">
          <Button variant="outline" @click="confirm = false">取消</Button
          ><Button
            @click="
              () => {
                s.confirmed = true
                s.category = -1
                confirm = false
                notify('已确认当前示例版本')
              }
            "
            ><CircleCheck />确认版本</Button
          >
        </div>
      </DialogContent></Dialog
    >
  </template>
</template>
