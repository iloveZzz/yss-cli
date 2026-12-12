<script setup lang="ts">
import { computed } from 'vue'
import {
  ChevronDown,
  FileDiff,
  LockKeyhole,
  ArrowRight,
  Smartphone,
  Clock3,
  AppWindow,
  TriangleAlert,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import WriteScope from '@mobile/WriteScope.vue'
import FeltAvatar from './FeltAvatar.vue'
import Device from '@mobile/Device.vue'
import filesArt from '@mobile/art/felt/review-files.webp'
import windowArt from '@mobile/art/felt/review-window.webp'
import type { Task } from './model'

const props = defineProps<{ task: Task; caption: string; approval: boolean; online: boolean }>()
defineEmits<{ expand: []; reconcile: [accepted: boolean] }>()
const write = computed(() => props.task.phase === 'write')
const fileCount = computed(() => (props.task.changes?.length ?? 0) + ' 个文件')
</script>
<template>
  <article v-if="approval" class="box stack decision review" :class="{ reading: task.read }">
    <div class="task-top">
      <span class="kind" :data-kind="task.phase">{{ caption }}</span>
      <span class="project">{{ task.project }}</span>
      <time>{{ task.time }}</time>
    </div>
    <div class="review-intro">
      <h3>{{ task.title }}</h3>
      <p>{{ task.desc }}</p>
    </div>
    <div class="scope-panel" :class="{ expanded: task.read }">
      <Button
        variant="ghost"
        class="scope-trigger"
        :aria-expanded="task.read"
        :aria-label="task.read ? '收起' : write ? fileCount + '，查看差异' : '打印预览，查看范围'"
        @click="$emit('expand')"
      >
        <Transition name="review-illustration">
          <img v-if="!task.read" class="review-art" :src="write ? filesArt : windowArt" alt="" />
        </Transition>
        <span class="scope-label">
          <component :is="write ? FileDiff : AppWindow" />
          {{ write ? fileCount : '打印预览' }}
          <span>{{ task.read ? '收起' : write ? '查看差异' : '查看范围' }}</span>
          <ChevronDown />
        </span>
      </Button>
      <div v-if="task.read" class="stack scope">
        <template v-if="write">
          <WriteScope
            :files="task.changes || []"
            :directories="['src/main/', 'src/test/']"
            branch="main"
            head="c4a7e083"
            action="编辑"
          />
        </template>
        <template v-else>
          <img class="window-art" :src="windowArt" alt="" />
          <p class="attention"><TriangleAlert />仅此窗口置前一次，可能打断操作。</p>
        </template>
      </div>
    </div>
  </article>
  <article v-else class="box stack decision">
    <div class="identity">
      <FeltAvatar :host="task.host" :bot="task.bot" />
      <div class="grow">
        <div class="task-top">
          <span class="kind" :data-kind="task.phase">{{ caption }}</span>
          <span class="project">{{ task.project }}</span>
          <time>{{ task.time }}</time>
        </div>
        <h3>{{ task.title }}</h3>
      </div>
    </div>
    <div v-if="task.phase === 'handoff'" class="mask">
      <div aria-hidden="true">
        <Smartphone /><ArrowRight /><Device :server="task.host === '7B12'" :alternate="task.host === '3C8E'" />
      </div>
      <strong>请在电脑上完成验证</strong>
      <small><LockKeyhole />画面已隐藏</small>
    </div>
    <p v-else>{{ task.desc }}</p>
    <small v-if="task.handler">接手助手 · {{ task.handler }}</small>
    <template v-if="task.phase === 'unknown' && online">
      <small><Clock3 />等待原请求回执，暂不能重发。</small>
      <Button @click="$emit('reconcile', true)">模拟核对 · 已受理</Button>
      <Button variant="outline" @click="$emit('reconcile', false)">模拟核对 · 未受理</Button>
    </template>
  </article>
</template>
