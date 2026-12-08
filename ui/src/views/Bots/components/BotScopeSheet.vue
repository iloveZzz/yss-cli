<script setup lang="ts">
import { LockKeyhole } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import {
  botProfiles,
  type Assistant,
  type BotCatalog,
  type BotCheckout,
  type BotConfiguration,
  type BotConversationView,
  type BotRuntime,
  type BotRuntimeStatus,
  type Channel,
} from '@/services/workbench-bots'
import BotRuntimeFields from './BotRuntimeFields.vue'

defineProps<{
  open: boolean
  conv?: BotConversationView['conversation']
  hasRounds: boolean
  projects: BotCatalog['projects']
  scopeProject: string
  stagedScope?: BotCheckout
  scopeRuntime?: BotRuntime
  checkBusy: boolean
  scopeError: string
  conversationError: string
  canChange: boolean
  operation: boolean
  runtimeLabel: string
  runtimeModelLabel: string
  recipient?: Assistant
  channelOwner?: Channel
  effectiveConfiguration?: BotConfiguration
  configurationError: string
  canRequestEdit: boolean
  availability?: BotRuntimeStatus
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:scopeProject': [value: string]
  'update:scopeRuntime': [value: BotRuntime]
  saveScope: []
  revokeEdit: []
  prepareGrant: []
}>()
</script>

<template>
  <Sheet :open="open" @update:open="emit('update:open', $event)">
    <SheetContent class="bot-scope-sheet">
      <SheetTitle>运行设置</SheetTitle>
      <SheetDescription>核对本会话的工程、检出、模型和本轮权限。</SheetDescription>
      <div v-if="conv" class="grid gap-4 px-4 pb-5">
        <Select
          :model-value="scopeProject || 'private'"
          :disabled="hasRounds || !canChange"
          @update:model-value="emit('update:scopeProject', $event === 'private' ? '' : String($event))"
        >
          <SelectTrigger aria-label="关联工程" class="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="private">独立范围</SelectItem>
            <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
          </SelectContent>
        </Select>
        <p v-if="checkBusy" role="status" class="muted">正在核对工程…</p>
        <p v-if="scopeError || conversationError" class="bot-notice" role="alert">{{ scopeError || conversationError }}</p>
        <dl v-if="stagedScope" class="bot-scope-facts">
          <dt>工程路径</dt><dd>{{ stagedScope.path }}</dd>
          <dt>分支及版本</dt><dd>{{ stagedScope.branch ?? '分离 HEAD' }} · {{ stagedScope.head }}</dd>
        </dl>
        <BotRuntimeFields
          v-if="scopeRuntime && !hasRounds"
          :model-value="scopeRuntime"
          host-label="本会话宿主"
          model-label="本会话模型"
          :disabled="!canChange"
          @update:model-value="emit('update:scopeRuntime', $event)"
        />
        <p v-else class="muted">{{ runtimeLabel }} · ACP · {{ runtimeModelLabel }}</p>
        <dl v-if="recipient && effectiveConfiguration" class="bot-scope-facts">
          <dt>接手助手</dt><dd>{{ recipient.settings.name }}</dd>
          <dt>指令来源</dt><dd>{{ botProfiles[recipient.settings.profile].label }} Profile{{ recipient.settings.instruction ? ' · 角色指令' : '' }}{{ channelOwner?.settings.instruction ? ' · 频道指令' : '' }}</dd>
          <dt>记忆</dt><dd>{{ channelOwner ? '频道不使用私有记忆' : effectiveConfiguration.options.memoryEnabled
            ? '已启用 · ' + effectiveConfiguration.options.memories.filter(row => row.state === 'saved').length + ' 条' : '已暂停' }}</dd>
          <dt>可用技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && skill.available).map(skill => skill.name).join('、') || '暂无' }}</dd>
          <template v-if="effectiveConfiguration.skills.some(skill => skill.enabled && !skill.available)">
            <dt>待核对技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && !skill.available).map(skill => skill.name + ' · ' + skill.reason).join('、') }}</dd>
          </template>
          <template v-if="conv.checkout">
            <dt>目录范围</dt><dd>{{ effectiveConfiguration.scope.reason || Object.keys(effectiveConfiguration.scope.directories).join('、') || '工程默认范围' }}</dd>
          </template>
        </dl>
        <p v-else-if="configurationError" class="bot-notice" role="status">{{ configurationError }}</p>
        <p class="muted">{{ conv.grant ? '本轮编辑待发送' : conv.checkout ? effectiveConfiguration?.scope.reason || '只读' : '独立范围' }}</p>
        <Button :disabled="!canChange || checkBusy || (!!scopeProject && !stagedScope) || operation" @click="emit('saveScope')">采用设置</Button>
        <Button v-if="conv.grant" type="button" variant="outline" :disabled="!canChange" @click="emit('revokeEdit')">撤回本轮编辑</Button>
        <Button v-else-if="conv.checkout && canRequestEdit" type="button" variant="outline" :disabled="!canChange || !availability?.available" @click="emit('prepareGrant')">
          <LockKeyhole />申请本轮编辑
        </Button>
        <p v-else-if="conv.checkout && effectiveConfiguration?.options.permission === 'readOnly'" class="muted">接手助手的工程权限上限为仅只读。</p>
      </div>
    </SheetContent>
  </Sheet>
</template>
