<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import { dateLabel } from '@/services/workbench'
import type { DeliveryTriageView, StoredTriageDraft, StoredTriageItem } from '@/services/workbench-autonomy'
import { TRIAGE_VERDICT_LABELS } from '../hooks/useAutonomyActions'

export interface MrBindFormState {
  platform: 'github' | 'gitlab'
  origin: string
  slug: string
  mrNumber: number
}

const props = defineProps<{
  specId: string
  triage?: DeliveryTriageView
  activeDraft?: StoredTriageDraft
  bindForm: MrBindFormState
  ignoreReasonMap: Record<string, string>
  busy: boolean
}>()

const emit = defineEmits<{
  'update:bindForm': [value: MrBindFormState]
  'update:ignoreReason': [itemId: string, value: string]
  dismissDraft: []
  bindMr: []
  unbindMr: []
  refreshTriage: [useLlm: boolean]
  exportDraft: [item: StoredTriageItem]
  ignoreItem: [item: StoredTriageItem]
}>()

const bindPlatformOptions = [
  { value: 'github', label: 'GitHub' },
  { value: 'gitlab', label: 'GitLab' },
]

function patchBind(partial: Partial<MrBindFormState>) {
  emit('update:bindForm', { ...props.bindForm, ...partial })
}
</script>

<template>
  <!-- Isolated Draft Dual-Column Preview -->
  <div v-if="activeDraft" class="delivery-inset">
    <div class="delivery-heading">
      <div>
        <h4>隔离待审 Mandate 草稿（MR #{{ activeDraft.mrNumber }} · <code>{{ activeDraft.headSha.slice(0, 10) }}</code>）</h4>
        <small>已严格剔除同 MR 下超范围与信息不足项；以下分栏区隔已采用 Spec 条款与不可信外部摘录。</small>
      </div>
      <Button type="button" variant="ghost" size="sm" @click="emit('dismissDraft')">清除草稿引用</Button>
    </div>
    <div class="grid gap-3 md:grid-cols-2">
      <div class="rounded border p-2 text-xs space-y-1">
        <strong>已采用 Spec 条款（可信依据）</strong>
        <p class="muted">Spec 摘要：<code>{{ activeDraft.adoptedSpecSection.specDigest.slice(0, 12) }}</code></p>
        <p v-if="activeDraft.adoptedSpecSection.affectedAcs.length">
          受影响 AC：{{ activeDraft.adoptedSpecSection.affectedAcs.join('、') }}
        </p>
        <pre>{{ activeDraft.adoptedSpecSection.specExcerpt }}</pre>
      </div>
      <div class="rounded border p-2 text-xs space-y-1">
        <strong>不可信外部上下文（仅作参考，不可扩权）</strong>
        <div v-for="ext in activeDraft.untrustedExternalSection" :key="ext.triageItemId" class="space-y-1">
          <p>
            <Badge variant="outline">不可信外部输入</Badge>
            · {{ ext.author ?? '未知作者' }}
            <a v-if="ext.url" :href="ext.url" target="_blank" rel="noreferrer">查看原文</a>
          </p>
          <pre>{{ ext.untrustedExcerpt }}</pre>
        </div>
      </div>
    </div>
  </div>

  <!-- L0 Read-Only MR Triage Section -->
  <div class="delivery-inset">
    <div class="delivery-heading">
      <div>
        <h4 id="delivery-triage-heading" tabindex="-1">L0 只读 MR / CI 分诊</h4>
        <small>仅监测显式绑定的单个 MR，不自动修改代码、不自动签发 Mandate、不回写远端评论。</small>
      </div>
      <div v-if="triage?.binding && triage.binding.status !== 'unbound'" class="inline-actions">
        <Button type="button" variant="outline" size="sm" :disabled="busy" @click="emit('refreshTriage', false)">立即刷新</Button>
        <Button type="button" variant="outline" size="sm" :disabled="busy" @click="emit('refreshTriage', true)">只读 LLM 深度分诊</Button>
        <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="emit('unbindMr')">解绑 MR</Button>
      </div>
    </div>

    <div v-if="triage?.binding && triage.binding.status !== 'unbound'">
      <p>
        <Badge :variant="triage.binding.status === 'active' ? 'secondary' : 'destructive'">{{ triage.binding.status }}</Badge>
        · <a :href="triage.binding.mrUrl" target="_blank" rel="noreferrer">{{ triage.binding.slug }} #{{ triage.binding.mrNumber }}</a>
        · MR 状态：{{ triage.binding.lastMrStatus }}
        <span v-if="triage.binding.lastHeadSha"> · HEAD <code>{{ triage.binding.lastHeadSha.slice(0, 10) }}</code></span>
        <span v-if="triage.binding.lastSuccessAt"> · 上次成功拉取：{{ dateLabel(triage.binding.lastSuccessAt) }}</span>
      </p>
      <p v-if="triage.binding.lastPollError" class="notice error">
        最近拉取告警（{{ triage.binding.lastPollError.code }}）：{{ triage.binding.lastPollError.message }}
      </p>
    </div>

    <form v-else class="delivery-form" @submit.prevent="emit('bindMr')">
      <div class="grid gap-3 md:grid-cols-4">
        <label>
          平台
          <SingleSelect :model-value="bindForm.platform" :options="bindPlatformOptions" @update:model-value="patchBind({ platform: $event as MrBindFormState['platform'] })" />
        </label>
        <label>
          实例 Origin
          <input :value="bindForm.origin" type="url" required placeholder="https://github.com" @input="patchBind({ origin: ($event.target as HTMLInputElement).value })" />
        </label>
        <label>
          仓库路径（owner/repo）
          <input :value="bindForm.slug" required placeholder="owner/repo" @input="patchBind({ slug: ($event.target as HTMLInputElement).value })" />
        </label>
        <label>
          PR / MR 编号
          <input :value="bindForm.mrNumber" type="number" min="1" required @input="patchBind({ mrNumber: Number(($event.target as HTMLInputElement).value) || 1 })" />
        </label>
      </div>
      <Button type="submit" variant="outline" size="sm" :disabled="busy">显式绑定 MR</Button>
    </form>

    <ul v-if="triage?.items.length" class="delivery-list">
      <li v-for="item in triage.items" :key="item.id">
        <Badge :variant="item.verdict === 'in_spec' ? 'secondary' : 'destructive'">
          {{ TRIAGE_VERDICT_LABELS[item.verdict] }}
        </Badge>
        <Badge variant="outline">不可信外部上下文</Badge>
        <Badge v-if="item.injectionDetected" variant="destructive">已拦截疑似注入</Badge>
        <Badge variant="outline">{{ item.lifecycle }}</Badge>
        <span>{{ item.summary }}</span>
        <small>
          {{ item.sourceKind }} · {{ item.untrustedPayload.author ?? '未知' }}
          <template v-if="item.untrustedPayload.createdAt"> · {{ dateLabel(item.untrustedPayload.createdAt) }}</template>
          <template v-if="item.untrustedPayload.filePath">
            · <code>{{ item.untrustedPayload.filePath }}<template v-if="item.untrustedPayload.line">:{{ item.untrustedPayload.line }}</template></code>
          </template>
          <template v-if="item.untrustedPayload.url">
            · <a :href="item.untrustedPayload.url" target="_blank" rel="noreferrer">查看原文</a>
          </template>
        </small>
        <p v-if="item.affectedAcs.length" class="muted">受影响 AC：{{ item.affectedAcs.join('、') }}</p>
        <p v-if="item.verdict === 'out_of_spec'" class="muted">
          治理红线：疑似超出当前已采用 Spec，禁止直接生成写入草稿，请先返回原 Spec 修订并采用新版后再开任务。
          <RouterLink :to="'/specs/' + encodeURIComponent(specId)" class="release-link">
            定位原 Spec 发起修订
          </RouterLink>
        </p>
        <p v-if="item.untrustedPayload.redactedReason" class="muted">{{ item.untrustedPayload.redactedReason }}</p>
        <pre v-else-if="item.untrustedPayload.rawExcerpt">{{ item.untrustedPayload.rawExcerpt }}</pre>
        <div v-if="item.lifecycle === 'active'" class="inline-actions">
          <Button
            v-if="item.verdict === 'in_spec'"
            type="button"
            size="sm"
            variant="outline"
            :disabled="busy"
            @click="emit('exportDraft', item)"
          >
            导出隔离 Mandate 草稿
          </Button>
          <input
            :value="ignoreReasonMap[item.id] ?? ''"
            placeholder="忽略理由（可选）"
            class="rounded border bg-background px-2 py-1 text-xs"
            @input="emit('update:ignoreReason', item.id, ($event.target as HTMLInputElement).value)"
          />
          <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="emit('ignoreItem', item)">忽略</Button>
        </div>
      </li>
    </ul>
  </div>
</template>
