<script setup lang="ts">
import { computed, onMounted, onScopeDispose, shallowRef } from 'vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { dshReadOnlyView, errorMessage } from '@/services/workbench'
import {
  readOpenUiModelSettings,
  saveOpenUiModelSettings,
  type OpenUiModelSettingsSnapshot,
} from '@/services/workbench-openui'

const snapshot = shallowRef<OpenUiModelSettingsSnapshot | null>(null)
const selectedKey = shallowRef('')
const loading = shallowRef(false)
const saving = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
const owner = new AbortController()

const allModelOptions = computed(() => {
  const options: Array<{ key: string; host: string; provider: string; id: string; label: string; description?: string }> = []
  for (const hostEntry of snapshot.value?.hosts ?? []) {
    if (!hostEntry.available) continue
    for (const model of hostEntry.models) {
      const key = `${hostEntry.host}::${model.provider}/${model.id}`
      const hasDistinctName = Boolean(model.displayName && model.displayName !== model.id)
      options.push({
        key,
        host: hostEntry.host,
        provider: model.provider,
        id: model.id,
        label: hasDistinctName ? model.displayName! : `${model.provider}/${model.id}`,
        description: hasDistinctName ? `${model.provider}/${model.id}` : undefined,
      })
    }
  }
  return options
})

const selectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '跟随宿主默认可用模型（推荐）' },
  ...allModelOptions.value.map(item => ({
    value: item.key,
    label: `[${item.host}] ${item.label}`,
    description: item.description,
    group: item.host.toUpperCase(),
  })),
])

const effectiveSourceLabel = computed(() => {
  const src = snapshot.value?.effective?.source
  if (src === 'env') return '环境变量覆盖'
  if (src === 'settings') return '设置指定'
  if (src === 'host_default') return '宿主默认'
  return ''
})

const unavailableHosts = computed(() =>
  (snapshot.value?.hosts ?? []).filter(item => !item.available && item.message),
)

function syncSelectedFromSnapshot(data: OpenUiModelSettingsSnapshot) {
  if (data.settingsModel) {
    const hostPrefix = data.settingsModel.host ?? data.effective?.host ?? ''
    const match = allModelOptions.value.find(opt =>
      opt.provider === data.settingsModel!.provider &&
      opt.id === data.settingsModel!.id &&
      (!hostPrefix || opt.host === hostPrefix),
    )
    selectedKey.value = match
      ? match.key
      : `${hostPrefix}::${data.settingsModel.provider}/${data.settingsModel.id}`
  } else {
    selectedKey.value = ''
  }
}

async function load(refresh = false) {
  if (loading.value || owner.signal.aborted) return
  loading.value = true
  error.value = ''
  try {
    const data = await readOpenUiModelSettings({ refresh, signal: owner.signal })
    if (!owner.signal.aborted) {
      snapshot.value = data
      syncSelectedFromSnapshot(data)
    }
  } catch (cause) {
    if (!owner.signal.aborted) error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function save() {
  if (saving.value || dshReadOnlyView.value || owner.signal.aborted) return
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    let payload: { host?: string; provider: string; id: string } | null = null
    if (selectedKey.value) {
      const sep = selectedKey.value.indexOf('::')
      const host = sep > 0 ? selectedKey.value.slice(0, sep) : undefined
      const modelStr = sep >= 0 ? selectedKey.value.slice(sep + 2) : selectedKey.value
      const slash = modelStr.indexOf('/')
      if (slash > 0 && slash < modelStr.length - 1) {
        payload = {
          ...(host ? { host } : {}),
          provider: modelStr.slice(0, slash),
          id: modelStr.slice(slash + 1),
        }
      }
    }
    const updated = await saveOpenUiModelSettings(payload, owner.signal)
    if (!owner.signal.aborted) {
      snapshot.value = updated
      syncSelectedFromSnapshot(updated)
      notice.value = payload ? '已保存全局 OpenUI 编排模型配置。' : '已恢复跟随宿主默认模型。'
    }
  } catch (cause) {
    if (!owner.signal.aborted) error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

onMounted(() => { void load(false) })
onScopeDispose(() => { owner.abort() })
</script>

<template>
  <Card class="platform-section block gap-0 py-0 shadow-none" aria-label="OpenUI 编排模型设置">
    <div class="section-heading">
      <div>
        <h2>OpenUI 视图编排模型</h2>
        <p class="muted">
          统一作用于 Spec 进度研判、跨 Spec 态势问答与 Bot 智能排障；默认授予宿主最大可用权限并优先低思考档。
        </p>
      </div>
      <Button type="button" size="sm" variant="outline" :disabled="loading" @click="load(true)">
        <LoadingIndicator :active="loading" />
        {{ loading ? '探测中…' : '刷新可用模型' }}
      </Button>
    </div>

    <Alert v-if="error" role="alert" variant="destructive" class="notice error">{{ error }}</Alert>
    <p v-if="notice" role="status" class="muted">{{ notice }}</p>

    <div v-if="snapshot" class="space-y-3 pt-2">
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <span class="muted">当前生效：</span>
        <Badge v-if="snapshot.effective" variant="secondary">
          {{ snapshot.effective.host }} · {{ snapshot.effective.provider }}/{{ snapshot.effective.id }}
        </Badge>
        <Badge v-if="effectiveSourceLabel" variant="outline">
          来源：{{ effectiveSourceLabel }}
        </Badge>
        <Badge v-else-if="!snapshot.effective" variant="outline">暂无可用模型（将自动降级固定视图）</Badge>
        <Badge v-if="snapshot.envOverride" variant="outline">
          环境变量覆盖：{{ snapshot.envOverride.provider }}/{{ snapshot.envOverride.id }}
        </Badge>
      </div>

      <ul v-if="unavailableHosts.length" class="space-y-1 text-xs text-muted-foreground">
        <li v-for="item in unavailableHosts" :key="item.host">
          <strong>{{ item.host.toUpperCase() }}</strong> 暂不可用：{{ item.message }}
        </li>
      </ul>

      <p v-if="snapshot.envOverride" class="muted text-xs">
        当前工作台进程已设置 <code>YSS_WORKBENCH_PROGRESS_PILOT_MODEL</code>，优先级高于下方界面设置。
      </p>

      <div v-if="!dshReadOnlyView" class="flex flex-wrap items-center gap-2">
        <SingleSelect
          v-model="selectedKey"
          :options="selectOptions"
          size="sm"
          searchable
          search-placeholder="搜索模型名称或提供商…"
          aria-label="全局首选 OpenUI 编排模型"
          class="h-8 min-w-[260px] flex-1 text-xs"
          :disabled="saving"
        />
        <Button type="button" size="sm" class="h-8 text-xs" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存' }}
        </Button>
      </div>
      <p v-else class="muted text-xs">当前为 DSH 只读会话，仅可查看当前生效模型。</p>
    </div>
  </Card>
</template>
