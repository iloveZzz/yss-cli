<script setup lang="ts">
import InlineOperationStatus from '@/components/InlineOperationStatus.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Card } from '@/components/ui/card'
import { Alert } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'
import { shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import RestoreBackupForm from './RestoreBackupForm.vue'
import { vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { createBackup } from '@/services/workbench-platform'
import { errorMessage } from '@/services/workbench'
const task = shallowRef<'backup' | 'restore'>('backup')
const archiveTarget = shallowRef('')
const busy = shallowRef(false)
const error = shallowRef('')
const jobId = shallowRef('')
const savedPath = shallowRef('')
function selectTask(value: string | number) {
  if (!busy.value && (value === 'backup' || value === 'restore')) task.value = value
}
async function backup() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const path = archiveTarget.value
    jobId.value = (await createBackup(path)).id
    savedPath.value = path
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Card class="platform-section block gap-0 py-0 shadow-none">
    <h2>备份与恢复</h2>
    <Tabs :model-value="task" :unmount-on-hide="false" activation-mode="manual" @update:model-value="selectTask">
      <TabsList v-scroll-edges.tabs class="segmented-tabs scroll-fade-x mt-1" moving-indicator aria-label="备份操作">
        <TabsTrigger value="backup" :disabled="busy">创建备份</TabsTrigger>
        <TabsTrigger value="restore" :disabled="busy">从归档恢复</TabsTrigger>
      </TabsList>
      <Alert v-if="error" class="notice error" variant="destructive">{{ error }}</Alert>
      <InlineOperationStatus v-if="jobId" v-workbench-arrival="jobId" :id="jobId">
        <p class="break-all">已保存到 {{ savedPath }}</p>
      </InlineOperationStatus>
      <TabsContent value="backup">
        <form class="form-stack" aria-label="创建备份" @submit.prevent="backup">
          <fieldset :disabled="busy" class="plain-fieldset form-stack">
            <legend class="sr-only">备份归档位置</legend>
            <Field class="gap-1.5">
              <FieldLabel for="backup-target">备份归档绝对路径（必填）</FieldLabel>
              <Input
                id="backup-target"
                v-model="archiveTarget"
                name="targetPath"
                required
                spellcheck="false"
                autocorrect="off"
                autocapitalize="none"
                placeholder="/absolute/path/workbench-backup.tar.gz"
                aria-describedby="backup-target-help"
              />
              <FieldDescription id="backup-target-help">
                导出当前个人数据的一致归档，完成后可在此核对保存位置。
              </FieldDescription>
            </Field>
            <div class="form-actions">
              <Button type="submit" :disabled="busy">
                <LoadingIndicator :active="busy && task === 'backup'" />
                {{ busy ? '正在安排…' : '创建一致备份' }}
              </Button>
            </div>
          </fieldset>
        </form>
      </TabsContent>
      <TabsContent value="restore">
        <RestoreBackupForm />
      </TabsContent>
    </Tabs>
  </Card>
</template>
