<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { verifyHomeProject, type HomeCheckResult } from '@/services/workbench-home-check'

const props = defineProps<{ conversationId:string; projectId:string; homeId:string; scopeVersion:string }>()
const preview = shallowRef<HomeCheckResult>()
const selected = ref('')
const note = ref('')
const busy = ref(false)
const running = ref(false)

async function perform(action:'list'|'run'|'stop') {
  const check = preview.value?.items?.find(row => row.id === selected.value)
  if (action === 'run' && !check) return
  busy.value = true
  note.value = ''
  if (action === 'run') running.value = true
  try {
    const { conversationId, ...scope } = props
    const result = await verifyHomeProject(conversationId, { action, ...scope,
      ...(action === 'run' ? { checkout:preview.value?.checkout, verifierId:check?.id, configDigest:check?.configDigest } : {}) })
    if (action === 'list') {
      preview.value = result
      running.value = !!result.running
      if (!result.items?.length) note.value = '该工程尚未启用受控验证器。'
    } else if (action === 'stop') {
      running.value = !!result.stopping
      note.value = running.value ? '正在核对进程是否退出' : '没有在途验证'
    } else {
      note.value = (result.status === 'passed' ? '通过' : result.status === 'stopped' ? '已停止' : '未通过') + (result.id ? ' · 凭据 ' + result.id : '')
    }
  } catch (cause) { note.value = errorMessage(cause) }
  finally {
    if (action === 'run') running.value = false
    busy.value = false
  }
}
</script>

<template>
  <div class="mt-1 flex flex-wrap items-center gap-1 text-xs">
    <Button v-if="!preview || running" type="button" size="xs" variant="outline" :disabled="busy" @click="perform('list')">
      {{ running ? '刷新状态' : '受控验证' }}
    </Button>
    <template v-else-if="preview.items?.length">
      <span>独立检出 {{ preview.head?.slice(0,8) }} · 不含未提交改动</span>
      <select v-model="selected" aria-label="受控验证器" class="max-w-full rounded border bg-background px-1 py-0.5">
        <option value="">选择已登记验证器</option>
        <option v-for="row in preview.items" :key="row.id" :value="row.id">{{ row.name }}</option>
      </select>
      <Button type="button" size="xs" variant="outline" :disabled="busy || !selected" @click="perform('run')">在隔离目录验证</Button>
    </template>
    <Button v-if="running" type="button" size="xs" variant="outline" @click="perform('stop')">停止验证</Button>
    <span v-if="note" class="break-all text-muted-foreground" role="status">{{ note }}</span>
  </div>
</template>
