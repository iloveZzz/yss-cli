<script setup lang="ts">
import { computed, ref } from 'vue'
import { useStorage } from '@vueuse/core'
import type { Assistant, BotAvatarChoice, BotCatalog, Channel } from '@/services/workbench-bots'
import type { ArchivePreview } from '@yss/protocol/contracts/bot-archive-cleanup'
import { Archive, MousePointer2, RotateCcw } from '@lucide/vue'
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'
import BotChannelAvatar from '@/views/Bots/components/BotChannelAvatar.vue'
import BotSidebar from '@/views/Bots/components/BotSidebar.vue'
import BotArchiveCleanupDialog from '@/views/Bots/components/BotArchiveCleanupDialog.vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'

const folders = ref([{ id: 'scrm', name: 'scrm 项目', collapsed: false }, { id: 'dev', name: '研发协作', collapsed: false }])
type Row = (Assistant & { channel: false }) | (Channel & { channel: true })
function assistant(id: string, name: string, shape: BotAvatarChoice['shape'], color: BotAvatarChoice['color'], archived = false): Row {
  return { id, version: 1, archived, channel: false, folderId: 'scrm',
    settings: { name, title: '', instruction: '', profile: 'custom', avatar: { shape, color },
      runtime: { host: 'pi', model: { provider: 'group', id: 'group/ccoder' } } } }
}
function channel(id: string, name: string, archived = false): Row {
  return { id, archived, channel: true, currentId: id, folderId: 'scrm',
    settings: { name, title: '', instruction: '', memberIds: ['spec','code'], defaultAssistantId: 'spec',
      expectedDelivery: '', purpose: '', memberDuties: {} } }
}
const initial = [
  assistant('spec','spec推进','shoulder-length','moss'), assistant('code','前端研发助手','crop','teal'),
  channel('team','项目协作频道'), assistant('qa','测试验收助手','glasses','gold',true),
  assistant('review','需求分析助手','updo','plum',true), assistant('busy','开发助手','crop','marine',true),
  channel('room','研发协作频道',true), channel('delivery','交付验收频道',true),
]
const rows = ref(structuredClone(initial))
const favorites = useStorage<string[]>('yss.bot.favorites', [])
const version = ref(1)
const width = ref(310)
const owner = ref('spec')
const cleanup = ref(false)
const moving = ref('')
const feedback = ref('')
const find = (id: string) => rows.value.find(row => row.id === id)!
const current = computed(() => find(owner.value))
function reset() {
  rows.value = structuredClone(initial)
  favorites.value = []
  owner.value = 'spec'
  feedback.value = ''
  version.value++
  for (const folder of folders.value) folder.collapsed = false
}
const source = computed<BotCatalog>(() => ({
  projects: [],
  catalog: { folders: folders.value, assistants: rows.value.filter(r => !r.channel), channels: rows.value.filter(r => r.channel), version: version.value },
  capabilities: { deleteArchivedObjects: true, deleteArchivedChannel: true },
  conversations: rows.value.map(r => ({ id: r.id, ownerId: r.id, title: '新话题', createdAt: new Date().toISOString(), version: 1, archived: false })),
  replies: ['提交已完成，已更新规格与验收条件。', '侧栏布局已完成，等待复核。', '今天的联调可以开始了。'].map((preview,i) =>
    ({ jobId: String(i), conversationId: initial[i].id, preview, at: new Date().toISOString(), eventId: i+1 })),
}))
async function preview(): Promise<ArchivePreview> {
  return { version: version.value, items: rows.value.filter(r => r.archived).map(r => ({
    id: r.id, kind: r.channel ? 'channel' : 'assistant', name: r.settings.name, conversationCount: 2, memberOf: [],
    reason: r.id === 'busy' ? '仍有待核对任务' : undefined,
  })) }
}
async function execute(versionSeen: number, targets: {id: string}[]) {
  if (versionSeen !== version.value) throw new Error('目录已更新，请重新检查。')
  const { items } = await preview()
  const deleted = items.filter(row => !row.reason && targets.some(t => t.id === row.id))
  rows.value = rows.value.filter(r => !deleted.some(d => d.id === r.id))
  favorites.value = favorites.value.filter(id => !deleted.some(d => d.id === id))
  version.value++
  if (!find(owner.value)) owner.value = ''
  return { deleted, skipped: [], deletedConversationIds: deleted.map(d => d.id) }
}
function move(id: string, folder: string | null) {
  find(id).folderId = folder
  moving.value = ''
  feedback.value = '已移动到' + (folders.value.find(f => f.id === folder)?.name ?? '未分组')
}
function archive(id: string, name: string, archived: boolean) {
  if (!confirm((archived ? '恢复' : '归档') + '「' + name + '」？')) return
  find(id).archived = !archived
  version.value++
}
function remove(row: Assistant | Channel) {
  if (row.id === 'busy') return alert('仍有待核对任务')
  if (confirm('从演示中删除「' + row.settings.name + '」？')) void execute(version.value, [row])
}
function hint() { feedback.value = '演示仅涵盖归档清理和侧栏菜单，此操作请在工作台中使用。' }
</script>

<template>
  <main class="demo pi-workspace bot-workbench" :style="{ '--width': width + 'px' }">
    <BotSidebar :source="source" :seen="{spec:1}" :activity="new Map()" :blocked="new Set()" :uncertain="false"
      :owner="owner" :last-seen="{}" :pending="false" @pick="owner = $event" @cleanup="cleanup = true"
      @archive="archive" @delete-assistant="remove" @delete-channel="remove" @move-direct="move" @move="moving = $event"
      @fold="$event.collapsed = !$event.collapsed" @copy="hint" @session="hint" @remove="hint" @rename="hint" @create="hint" @open-setup-guide="hint" />
    <article>
      <header><strong>Bot 工作区</strong><small>本地演示</small></header>
      <section>
        <BotChannelAvatar v-if="current?.channel" :members="source.catalog.assistants.slice(0,2)" :size="60" />
        <BotAvatar v-else-if="current" :avatar="current.settings.avatar" :identity="current.id" :size="60" />
        <h1>{{ current?.settings.name || '总览' }}</h1>
        <p aria-live="polite">{{ feedback || (current?.archived ? '已归档，可恢复或永久删除。' : '右键操作其他助手时，当前会话保持打开。') }}</p>
        <div class="examples">
          <div><MousePointer2 /><strong>整理会话</strong><p>右键点击助手或频道，加入常用或移到「研发协作」。</p></div>
          <div><Archive /><strong>清理归档</strong><p>点击「清理」查看待删除名单，试试勾选频道和保留受阻项。</p></div>
        </div>
      </section>
      <footer>
        <label>侧栏宽度　{{ width }} px <input v-model="width" type="range" min="200" max="420" /></label>
        <Button variant="outline" size="lg" @click="reset"><RotateCcw />重置演示数据</Button>
      </footer>
    </article>
    <BotArchiveCleanupDialog v-if="cleanup" :preview="preview" :execute="execute" @close="cleanup = false" />
    <Dialog :open="!!moving" @update:open="!$event && (moving = '')">
      <DialogContent><DialogHeader><DialogTitle>移动到文件夹</DialogTitle><DialogDescription>{{ find(moving)?.settings.name }}</DialogDescription></DialogHeader>
        <Button v-for="folder in [...folders,{id:null,name:'未分组'}]" :key="folder.name" variant="outline" :disabled="folder.id === find(moving)?.folderId" @click="move(moving, folder.id)">{{ folder.name }}</Button>
      </DialogContent>
    </Dialog>
  </main>
</template>

<style>
.demo.bot-workbench { display:grid; grid-template-columns: var(--width) minmax(0,1fr); height:100dvh; padding:12px; gap:12px; background:var(--workbench-glass-canvas); }
.demo .bot-navigation { margin:0; height:100%; min-height:0; border-radius:16px; background:var(--workbench-glass-popup,white); }
.demo article { background:rgb(255 255 255 / 58%); border-radius:16px; display:flex; flex-direction:column; justify-content:space-between; overflow:auto; }
.demo article :is(header,footer) { padding:16px 22px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
.demo article header { border-bottom:1px solid var(--desk-hairline); }
.demo article section { text-align:center; padding:20px; }
.demo article h1 { font-size:22px; margin-block:10px; }
.demo article :is(p,small) { color:var(--workbench-secondary); line-height:1.7; }
.demo .examples { margin:28px auto 0; max-width:490px; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr)); gap:12px; text-align:left; }
.demo .examples div { padding:16px; border-radius:14px; background:rgb(255 255 255 / 78%); box-shadow:var(--desk-rim); }
.demo .examples svg { width:16px; height:16px; display:inline; vertical-align:middle; margin-right:6px; color:var(--workbench-action); }
.demo .examples p { margin-top:6px; }
.demo article input { vertical-align:middle; margin-left:12px; }
@media(max-width:620px) { .demo.bot-workbench { grid-template-columns:100%; padding:0; } .demo article { display:none; } }
</style>
