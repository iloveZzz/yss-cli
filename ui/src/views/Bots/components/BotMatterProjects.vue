<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { matterHomes, type ChannelMatter, type MatterHome, type ProjectDecision } from '@/services/workbench-matters'

const props = defineProps<{ item: ChannelMatter; busy: boolean }>()
const emit = defineEmits<{ decide: [change: ProjectDecision] }>()
const choices = ref<MatterHome[]>([])
const selected = ref('')
const home = computed(() => choices.value.find(h => h.id === selected.value))
const ids = ref<string[]>([])
const pending = ref(false)
const note = ref('')
const delivery = ref('')
const goal = ref('')
function choose(id: string) {
  selected.value = id
  ids.value = [props.item.projectId]
}
async function load() {
  pending.value = true
  note.value = ''
  try {
    choices.value = (await matterHomes(props.item.conversationId)).homes
    choose(choices.value.find(h => h.id === props.item.home?.id)?.id ?? choices.value[0]?.id ?? '')
    if (!home.value) note.value = '没有可用的 Home。请核对主工程、成员绑定及实际检出。'
  } catch (cause) { note.value = errorMessage(cause) }
  finally { pending.value = false }
}
function accept() {
  if (!home.value) return
  const members = home.value.members.filter(p => ids.value.includes(p.projectId))
  emit('decide', { action: 'selectHome', homeId: home.value.id, mapDigest: home.value.mapDigest,
    projectIds: members.map(p => p.projectId), checkouts: members.map(p => p.checkout) })
  choices.value = []
}
</script>

<template>
  <section class="grid gap-1.5 text-xs">
    <p v-if="item.related" class="text-muted-foreground">关联原事项 {{ item.related.matterId.slice(0,8) }} · 独立授权与验收</p>
    <p v-if="item.home">{{ item.home.name }} · {{ item.home.members.map(p => p.name + (p.readOnly ? '（只读）' : '')).join('、') }}</p>
    <template v-if="item.deliveries.length">
      <p>本事项只跟踪正式交付。未覆盖的工作可单独建项，重新核对工程和授权。</p>
      <select v-model="delivery" aria-label="原正式交付" class="rounded border bg-background p-1">
        <option value="">选择原正式交付</option>
        <option v-for="d in item.deliveries" :key="d.id" :value="d.id">{{ d.title }}</option>
      </select>
      <template v-if="delivery">
        <textarea v-model.trim="goal" class="rounded border p-2" aria-label="独立目标" placeholder="仅填写未覆盖的独立目标" />
        <Button size="xs" variant="outline" :disabled="busy || !goal"
          @click="emit('decide',{ action: 'createRelatedMatter', deliveryId: delivery, goal })">另建关联事项</Button>
      </template>
    </template>
    <template v-else-if="item.projectId && !item.tasks.length && !item.scopes.some(s => ['approved','pending'].includes(s.status))">
      <Button v-if="!home" size="xs" variant="outline" :disabled="pending || busy" @click="load">从 Home 选择成员</Button>
      <p v-if="note" role="status">{{ note }}</p>
      <template v-if="home">
        <select :value="selected" aria-label="选择 Home" class="rounded border bg-background p-1"
          @change="choose(($event.target as HTMLSelectElement).value)">
          <option v-for="h in choices" :key="h.id" :value="h.id">{{ h.name }}</option>
        </select>
        <label v-for="p in home.members" :key="p.projectId" class="flex items-center gap-2">
          <input v-model="ids" type="checkbox" :value="p.projectId" :disabled="p.projectId === item.projectId">
          {{ p.name }} {{ p.projectId === item.projectId ? '· 主工程' : '' }} · {{ p.readOnly ? '只读' : '可申请修改' }}
        </label>
        <p class="text-muted-foreground">仅限勾选的成员仓，个人目录不会共享。变更后需重新核对接收范围。</p>
        <div class="flex gap-1">
          <Button size="xs" :disabled="busy" @click="accept">采用所选工程</Button>
          <Button size="xs" variant="ghost" @click="choices = []">取消</Button>
        </div>
      </template>
    </template>
  </section>
</template>
