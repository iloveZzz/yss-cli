<script setup lang="ts">
import { computed, nextTick, ref, toRef } from 'vue'
import { FileDiff, ArrowRight, ChevronRight, History } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { view, filters, go, jobs, matches, notify, projects, specs, setTab, recentJobs } from './state'
import Status from './Status.vue'
import PageHead from './PageHead.vue'
import SectionTabs from './SectionTabs.vue'
import SearchBox from './SearchBox.vue'

const job = computed(() => jobs[view.id])
const hasDiff = computed(() => job.value?.id === 0)
const spec = computed(() => specs[job.value.spec])
const project = computed(() => projects[spec.value.project])
const query = toRef(filters, 'jobSearch')
const review = ref(false)
const requests = ref(false)
const chosen = ref(false)
const resultHeading = ref<HTMLElement>()
function restoreReviewFocus(event: Event) {
  if (!chosen.value || job.value?.status !== '已接收') return
  event.preventDefault()
  nextTick(() => resultHeading.value?.focus())
}
const tabs = ['执行日志', '本次产物', '文件变更']
const filtered = computed(() =>
  recentJobs.value.filter((j) => matches(j.name + j.host + j.status, query.value)),
)
function accept() {
  if (!hasDiff.value || !chosen.value || job.value.status !== '待接收') return
  job.value.status = '已接收'
  review.value = false
  notify('示例成果已接收，未写入工程')
}
</script>
<template>
  <template v-if="!job">
    <PageHead :sub="(projects[view.scope]?.name || '全部工程') + '　·　按最近更新排序'">
      <Button variant="outline" @click="requests = true"><History />请求历史</Button>
      <Button v-if="view.scope >= 0" variant="outline" @click="go('jobs', -1, '', -1)">查看全部工程</Button>
    </PageHead>
    <Card class="panel">
      <header><SearchBox v-model="query" placeholder="搜索任务、宿主或状态" /></header>
      <Table v-if="filtered.length" scrollable scroll-label="执行记录">
        <TableHeader
          ><TableRow
            ><TableHead>任务 / 规格</TableHead><TableHead>宿主</TableHead><TableHead>状态</TableHead
            ><TableHead>更新时间</TableHead><TableHead>详情</TableHead></TableRow
          ></TableHeader
        >
        <TableBody
          ><TableRow v-for="j in filtered" :key="j.id">
            <TableCell
              ><Button variant="link" class="text-link" @click="go('jobs', j.id)">{{ j.name }}</Button
              ><small>{{ specs[j.spec].title }}</small></TableCell
            >
            <TableCell>{{ j.host }}</TableCell><TableCell><Status :value="j.status" /></TableCell
            ><TableCell>{{ j.time }}</TableCell>
            <TableCell
              ><Button variant="ghost" :aria-label="'查看' + j.name" @click="go('jobs', j.id)"
                ><ChevronRight /></Button
            ></TableCell> </TableRow
        ></TableBody>
      </Table>
      <div v-else class="blank">暂无执行记录</div>
    </Card>
    <Dialog v-model:open="requests"
      ><DialogContent class="popup"
        ><DialogTitle>请求历史</DialogTitle><DialogDescription>按本次执行记录查看请求。</DialogDescription>
        <Button
          v-for="j in recentJobs"
          :key="j.id"
          variant="ghost"
          @click="
            () => {
              requests = false
              go('jobs', j.id)
            }
          "
          >{{ j.time }}　{{ j.name }} <ArrowRight
        /></Button> </DialogContent
    ></Dialog>
  </template>
  <template v-else>
    <PageHead :title="job.name" :sub="project.name + '　·　' + job.host + '　·　' + job.time" back>
      <Button variant="outline" @click="go('specs', spec.id, '', project.id)">关联规格<ArrowRight /></Button>
      <Button
        v-if="hasDiff && job.status === '待接收'"
        @click="
          () => {
            chosen = false
            review = true
          }
        "
        ><FileDiff />审阅成果</Button
      >
    </PageHead>
    <Card class="panel overview"
      ><div class="inline">
        <h2 ref="resultHeading" tabindex="-1">执行结果</h2>
        <Status :value="job.status" />
      </div>
      <p>
        {{
          job.status === '待接收'
            ? '补充了部分联系人无法分配时的验收示例。请核对变更，再决定是否接收。'
            : job.status === '需核对'
              ? '尚未收到最终回执，请核对原请求。'
              : job.status === '执行中'
                ? '正在整理规格和关联资料。'
                : '本次执行已结束。'
        }}
      </p>
    </Card>
    <Card class="panel">
      <SectionTabs
        class="top-tabs"
        :labels="tabs"
        label="执行详情"
        :model-value="view.tab || tabs[0]"
        @update:model-value="setTab"
      />
      <div class="body-pad">
        <template v-if="!view.tab || view.tab === tabs[0]"
          ><div class="inline"><Status value="已完成" />读取规格 · {{ spec.title }}</div>
          <div class="line">{{ job.name }} <Status :value="job.status" /></div
        ></template>
        <template v-else-if="hasDiff">
          <p class="inline"><FileDiff /> docs/spec/contacts.md　<span class="add">+1</span></p>
          <Button
            variant="outline"
            @click="
              () => {
                chosen = false
                review = true
              }
            "
            >查看文件差异</Button
          >
        </template>
        <p v-else>暂无{{ view.tab }}</p>
      </div>
    </Card>
    <Dialog v-if="hasDiff" v-model:open="review">
      <DialogContent class="review" @close-auto-focus="restoreReviewFocus">
        <header>
          <DialogTitle>审阅成果 · {{ job.name }}</DialogTitle
          ><DialogDescription
            >{{ project.root }}　·　{{ project.branch }}　·　HEAD
            7bf9d38　·　模拟预览，不写入原工程</DialogDescription
          >
        </header>
        <div class="diff">
          <div class="inline">
            <Checkbox id="chosen" v-model="chosen" :disabled="job.status !== '待接收'" /><Label for="chosen"
              >docs/spec/contacts.md</Label
            ><Status :value="job.status" />
          </div>
          <div class="diff-grid">
            <article v-for="(title, i) in ['运行起点', '原工程当前内容', '运行结果']" :key="title">
              <h3>{{ title }}</h3>
              <p>## 批量分配</p>
              <p>提交前显示联系人数量和目标负责人。</p>
              <p v-if="i === 2" class="add">+ 处理结束后列出无法分配的联系人与原因。</p>
            </article>
          </div>
        </div>
        <footer>
          <Button variant="outline" @click="review = false">关闭</Button>
          <Button v-if="job.status === '待接收'" :disabled="!chosen" @click="accept"
            >接收所选文件（{{ chosen ? 1 : 0 }}）</Button
          >
        </footer>
      </DialogContent>
    </Dialog>
  </template>
</template>
