<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { CircleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import SingleSelect from '@/components/SingleSelect.vue'
import RailIcon from '@/components/WorkbenchRailIcon.vue'
import { nav, options, go, notify } from './state'
import PageHead from './PageHead.vue'
import SectionTabs from './SectionTabs.vue'
import Status from './Status.vue'
const sizes = ['mini', 'sm', 'lg'] as const
const names = ['默认紧凑 · 24 px', '尺寸对照 · 28 px', '尺寸对照 · 34 px']
const compare = ref(false)
const fields = ref(sizes.map(() => ({ value: '联系人批量分配', host: 'MiniMax Code' })))
const state = ref('正常')
const states = ['正常', '错误', '禁用']
const checked = ref(true)
const feedback = ref('已读取')
const samples = ['已读取', '首次加载', '空结果', '刷新失败']
const retrying = ref(false)
let timer = 0
function retry() {
  retrying.value = true
  timer = window.setTimeout(() => {
    retrying.value = false
    feedback.value = '已读取'
  }, 800)
}
watch(feedback, () => {
  clearTimeout(timer)
  retrying.value = false
})
onUnmounted(() => clearTimeout(timer))
</script>
<template>
  <PageHead sub="评审工具 · 默认紧凑布局"
    ><Button variant="outline" @click="go('workbench')">返回工作台</Button></PageHead
  >
  <Card class="panel">
    <header>
      <h2>表单与操作</h2>
      <Button variant="link" :aria-expanded="compare" @click="compare = !compare">{{
        compare ? '收起尺寸对照' : '对照其他尺寸'
      }}</Button>
    </header>
    <SectionTabs v-model="state" :labels="states" label="控件状态" />
    <div class="body-pad">
      <div v-for="(size, i) in compare ? sizes : sizes.slice(0, 1)" :key="size" class="sample-row">
        <Label :for="size">{{ names[i] }}</Label>
        <Input
          :id="size"
          v-model="fields[i].value"
          :size="size"
          :disabled="state === '禁用'"
          :aria-invalid="state === '错误'"
          :aria-describedby="state === '错误' ? 'sample-error' : undefined"
        />
        <SingleSelect
          v-model="fields[i].host"
          :aria-label="names[i] + ' 默认宿主'"
          :size="size"
          :disabled="state === '禁用'"
          :aria-invalid="state === '错误'"
          :aria-describedby="state === '错误' ? 'sample-error' : undefined"
          :options="options(['Pi', 'DeepSeek Harness', 'MiniMax Code'])"
        />
        <Button
          :size="size"
          variant="outline"
          :disabled="state === '禁用'"
          @click="
            () => {
              fields[i] = { value: '联系人批量分配', host: 'MiniMax Code' }
              state = '正常'
            }
          "
          >重置</Button
        >
        <Button :size="size" :disabled="state !== '正常'" @click="notify('已应用示例设置')">应用</Button>
      </div>
      <p v-if="state === '错误'" id="sample-error" role="alert" class="error">示例错误 · 请核对名称和宿主设置</p>
      <div class="inline">
        <Checkbox id="sample" v-model="checked" :disabled="state === '禁用'" /><Label for="sample"
          >显示状态与图标</Label
        >
      </div>
    </div>
  </Card>
  <Card v-if="checked" class="panel body-pad">
    <h2>状态反馈</h2>
    <div class="tools">
      <Status
        v-for="s in ['执行中', '待接收', '需核对', '已完成', '来源异常', '已合并', '已归档']"
        :key="s"
        :value="s"
      />
    </div>
    <h2>导航图标</h2>
    <div class="tools">
      <span v-for="[, name, icon] in nav.slice(0, 6)" :key="name" class="inline sample-icon"
        ><RailIcon :name="icon" />{{ name }}</span
      >
    </div>
  </Card>
  <Card class="panel">
    <header><h2>读取与恢复</h2></header>
    <SectionTabs v-model="feedback" label="读取状态" :labels="samples" />
    <div class="body-pad" :aria-busy="retrying || feedback === '首次加载'">
      <template v-if="feedback === '首次加载'">
        <small role="status">正在读取规格…</small>
        <Skeleton class="h-5 w-2/3" /><Skeleton class="h-4 w-1/2" />
      </template>
      <Empty v-else-if="feedback === '空结果'"
        ><EmptyDescription>当前筛选下没有规格</EmptyDescription>
        <Button variant="outline" @click="feedback = '已读取'">清除筛选</Button>
      </Empty>
      <template v-else>
        <Alert v-if="feedback === '刷新失败'" variant="destructive"
          ><CircleAlert /><AlertTitle>规格刷新失败</AlertTitle>
          <AlertDescription
            >已保留上次读取的内容。<Button variant="outline" :disabled="retrying" @click="retry"
              ><Spinner v-if="retrying" />{{ retrying ? '重试中' : '重试' }}</Button
            ></AlertDescription
          >
        </Alert>
        <div class="between">
          <strong>联系人批量分配</strong><Status :value="feedback === '已读取' ? '已核实' : '需核对'" />
        </div>
      </template>
    </div>
  </Card>
</template>
