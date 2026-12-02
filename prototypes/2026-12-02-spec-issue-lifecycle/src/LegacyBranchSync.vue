<script setup lang="ts">
import { ChevronRight, GitBranch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { DemoBranchSync } from './model'

defineProps<{ sync: DemoBranchSync; specPath: string }>()
const emit = defineEmits<{ pull: []; publish: [trigger: MouseEvent]; projects: [] }>()
</script>

<template>
  <details class="pane branch-sync">
    <summary>
      <ChevronRight class="branch-arrow" aria-hidden="true" />
      <span><GitBranch aria-hidden="true" /> Git 分支同步</span>
      <span class="muted">本机待发布 {{ sync.pending }} 条</span>
    </summary>
    <div class="branch-sync-body">
      <div class="section-header">
        <div>
          <p class="muted">产品规格 · yss/workbench-lifecycle</p>
          <p class="muted">{{ !sync.hasRead ? '尚未读取共享进度' : sync.shared ? '已读回共享进度' : '共享分支尚无记录' }}</p>
        </div>
        <div class="entry-actions">
          <Button variant="outline" @click="emit('pull')">拉取进度</Button>
          <Button variant="outline" :disabled="sync.pending === 0" @click="emit('publish', $event)">发布进度</Button>
        </div>
      </div>
      <details class="branch-detail">
        <summary>待发布与共享记录</summary>
        <p class="muted">本机待发布 {{ sync.pending }} 条 · 已共享 {{ sync.shared }} 条</p>
      </details>
      <details class="branch-detail">
        <summary>Spec 与本机工程绑定</summary>
        <p class="muted">产品规格 · <code>{{ specPath }}</code></p>
        <Button variant="link" class="evidence-source" @click="emit('projects')">查看工程</Button>
      </details>
    </div>
  </details>
</template>
