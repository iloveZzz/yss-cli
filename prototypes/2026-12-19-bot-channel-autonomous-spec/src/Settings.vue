<script setup lang="ts">
import { computed, nextTick, toRefs, useTemplateRef } from 'vue'
import { Button } from '@/registry/new-york-v4/ui/button'
import { Input } from '@/registry/new-york-v4/ui/input'
import { Label } from '@/registry/new-york-v4/ui/label'
import { Field } from '@/registry/new-york-v4/ui/field'
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox'
import { ChevronDown, Folder, Plus, Search } from '@lucide/vue'
import { channel, people } from './catalog'
import { workspace } from './workspace'
import Face from './Face.vue'
import Picker from './Picker.vue'

defineProps<{ docked?: boolean }>()
const { s, room, works, close, updateRoom, editorUI, discardSettings, settingsDirty } = workspace()
const { query, details, expanded, error } = toRefs(editorUI)
const form = useTemplateRef<HTMLFormElement>('form')
const create = s.panel === 'new'
const config = s.edit!
const fixed = computed(() => !create && works.value.length > 0)
const notifications = [
  ['normal', '交付或需要决定时'],
  ['quiet', '仅需要我决定时'],
] as const
const abilities = [
  '可兼任本次协调，不代替独立验收。',
  '只处理授权的后端范围，产出可供联调的候选版本。',
  '只处理授权的前端范围，按选定规格交付页面改动。',
  '编写改动的人不能代替测试助手验收。',
  '本频道已有合格成员可兼任协调。',
]

// 保留原成员行，取消勾选后可原位恢复。筛选和展开都不修改草稿。
const initialTeam = new Set([...(create ? channel().team : room.value.team), ...config.team])
const required = computed(
  () => new Set(create ? [] : works.value.flatMap((w) => (w.status === 'member' ? w.needs : []))),
)
const term = computed(() => query.value.trim().toLowerCase())
const rows = computed(() =>
  people
    .map((p, i) => {
      const selected = config.team.includes(i)
      const needed = required.value.has(i)
      const active = create
        ? []
        : works.value.filter(
            (w) => w.actorIds.includes(i) && !['done', 'revoked', 'stopped'].includes(w.status),
          )
      const inUse = active.some((w) => !['grant', 'member', 'blocked'].includes(w.status))
      const removing = !selected && active.length > 0
      const candidate = !initialTeam.has(i) && !needed && !selected
      return { p, i, selected, needed, inUse, removing, candidate }
    })
    .sort((a, b) => Number(b.needed) - Number(a.needed)),
)
const visible = computed(() =>
  rows.value.filter(({ p, i, candidate }) =>
    term.value
      ? [p.name, p.short, p.about, p.repo, abilities[i]].join(' ').toLowerCase().includes(term.value)
      : expanded.value || !candidate,
  ),
)
const canExpand = computed(() => expanded.value || rows.value.some((row) => row.candidate))
const nameError = computed(() => !!error.value && !config.title.trim())
const teamError = computed(() => !!error.value && !config.team.length)

function toggle(i: number, v: boolean) {
  if (rows.value.find((row) => row.i === i)?.inUse) return
  config.team = v ? [...config.team, i].sort((a, b) => a - b) : config.team.filter((n) => n !== i)
}
function focusField(id: string) {
  void nextTick(() => form.value?.querySelector<HTMLElement>('#' + id)?.focus())
}
function clearSearch() {
  query.value = ''
  focusField('member-search')
}
function commit() {
  config.title = config.title.trim()
  error.value = !config.title ? 'room-name' : !config.team.length ? 'member-search' : ''
  if (error.value) {
    focusField(error.value)
    return
  }
  const changes = []
  if (config.title !== room.value.title) changes.push('名称改为 ' + config.title)
  const added = config.team.filter((i) => !room.value.team.includes(i))
  const removed = room.value.team.filter((i) => !config.team.includes(i))
  if (added.length) changes.push('加入 ' + added.map((i) => people[i].name).join('、'))
  if (removed.length) changes.push('移除 ' + removed.map((i) => people[i].name).join('、'))
  if (config.project !== room.value.project) changes.push('项目改为 ' + (config.project || '仅讨论'))
  if (config.quiet !== room.value.quiet)
    changes.push('通知改为「' + notifications[config.quiet ? 1 : 0][1] + '」')
  if (changes.length || create) config.changes.unshift(create ? '已在原型新建频道' : changes.join('，'))
  updateRoom(config, create)
}
</script>

<template>
  <form ref="form" id="channel-form" class="settings" novalidate @submit.prevent="commit">
    <div class="scroll fields">
      <div class="edit-heading">
        <Face :group="config.team" :size="43" />
        <Field>
          <Label for="room-name">频道名称</Label>
          <Input
            id="room-name"
            v-model="config.title"
            placeholder="如  登录体验优化"
            required
            maxlength="120"
            :aria-invalid="nameError"
            :aria-describedby="nameError ? 'room-name-error' : undefined"
          />
          <p v-if="nameError" id="room-name-error" class="field-error" role="alert">请输入频道名称</p>
        </Field>
      </div>
      <div>
        <div class="twocol" :class="{ 'fixed-project': fixed }">
          <Field>
            <Label :for="fixed ? undefined : 'room-project'">项目</Label>
            <span v-if="fixed" class="fixed-value">
              <Folder aria-hidden="true" />{{ config.project || '仅讨论' }}
            </span>
            <Picker
              v-else
              id="room-project"
              label="选择项目"
              :value="config.project || 'none'"
              :options="[
                ['hello', 'hello'],
                ['none', '暂不绑定，仅讨论'],
              ]"
              @change="(v) => (config.project = v === 'none' ? '' : v)"
            />
          </Field>
          <Field>
            <Label for="member-notifications">通知我</Label>
            <Picker
              id="member-notifications"
              label="通知我"
              :options="notifications"
              :value="config.quiet ? 'quiet' : 'normal'"
              @change="(v) => (config.quiet = v === 'quiet')"
            />
          </Field>
        </div>
        <p v-if="fixed" class="meta fixed-hint">已有工作记录，不能更换项目。</p>
      </div>
      <section aria-labelledby="member-title" :aria-describedby="teamError ? 'team-error' : undefined">
        <div class="section-title">
          <span id="member-title">频道成员</span>
          <small aria-live="polite">已选 {{ config.team.length }} 位</small>
          <Button v-if="query" type="button" variant="ghost" class="mini link" @click="clearSearch">
            清除搜索
          </Button>
          <Button
            v-else-if="canExpand"
            id="member-candidates"
            type="button"
            variant="ghost"
            class="mini link"
            :aria-expanded="expanded"
            aria-controls="member-list"
            @click="expanded = !expanded"
          >
            <Plus v-if="!expanded" aria-hidden="true" />{{ expanded ? '收起候选' : '添加成员' }}
          </Button>
        </div>
        <div class="member-search">
          <Search aria-hidden="true" />
          <Input
            id="member-search"
            type="search"
            v-model="query"
            placeholder="搜索助手或能力"
            aria-label="搜索助手"
            aria-controls="member-list"
            :aria-describedby="teamError ? 'team-error' : undefined"
            @keydown.enter.prevent
          />
        </div>
        <p v-if="teamError" id="team-error" class="field-error" role="alert">请至少选择一位成员</p>
        <div id="member-list" class="roster" :aria-invalid="teamError">
          <div v-for="{ p, i, selected, needed, inUse, removing } of visible" :key="i" class="member-row">
            <div class="person" data-slot="member">
              <Face :person="i" :size="31" />
              <span>
                <Label :for="'member-' + i">{{ p.name }}</Label>
                <small class="repo-row">
                  <Folder aria-hidden="true" />
                  {{ !config.project ? '仅讨论' : p.repo === 'hello' ? '跟随主工程' : p.repo }}
                </small>
                <small v-if="inUse" :id="'member-state-' + i">工作进行中，移除前需先移交</small>
                <small v-else-if="needed" :id="'member-state-' + i" :class="{ missing: !selected }">
                  {{ selected ? '保存后补齐此成员' : '在办工作缺少这位助手' }}
                </small>
                <small v-else-if="removing" :id="'member-state-' + i" class="missing">
                  移除后，相关工作将等待补人
                </small>
              </span>
              <Button
                :id="'member-details-' + i"
                type="button"
                size="icon"
                variant="ghost"
                class="ico"
                :aria-label="p.name + '的分工'"
                :aria-expanded="details === i"
                :aria-controls="details === i ? 'member-note-' + i : undefined"
                @click="details = details === i ? -1 : i"
              >
                <ChevronDown aria-hidden="true" />
              </Button>
              <Checkbox
                :aria-label="p.name"
                :aria-describedby="inUse || needed || removing ? 'member-state-' + i : undefined"
                :id="'member-' + i"
                :model-value="selected"
                :disabled="inUse"
                @update:model-value="(v) => toggle(i, v === true)"
              />
            </div>
            <p v-if="details === i" :id="'member-note-' + i" class="member-note">
              {{ p.about }}。{{ abilities[i] }}
            </p>
          </div>
          <p v-if="!visible.length" class="member-note" role="status">没有匹配的助手，已选成员保持不变。</p>
        </div>
        <p class="meta">按工作需要自动分工。加入频道不会授予工程写入权限。</p>
      </section>
    </div>
    <footer v-if="!docked || settingsDirty" :class="{ 'dock-actions': docked }">
      <small v-if="docked">修改尚未保存</small>
      <Button
        v-if="!create && settingsDirty"
        type="button"
        class="mini discard"
        variant="ghost"
        @click="discardSettings()"
        >放弃修改</Button
      >
      <Button v-if="!docked" variant="outline" type="button" @click="close">{{
        create ? '取消' : '关闭'
      }}</Button>
      <Button v-if="!docked" type="submit">{{ create ? '创建频道' : '保存' }}</Button>
    </footer>
  </form>
</template>

<style scoped>
.settings .fields {
  container: channel-fields / inline-size;
}
.fields .twocol:not(.fixed-project) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
@container channel-fields (width < 340px) {
  .fields .twocol:not(.fixed-project) {
    grid-template-columns: minmax(0, 1fr);
    gap: 9px;
  }
}
@container channel-fields (width < 278px) {
  .fields .twocol.fixed-project {
    grid-template-columns: minmax(0, 1fr);
    gap: 9px;
  }
}
.settings .fixed-hint,
.settings .field-error {
  margin-block-start: 5px;
}
.settings .field-error {
  color: var(--ap-bad);
  font-size: 12px;
  line-height: 1.5;
}
.settings .section-title {
  flex-wrap: wrap;
  gap: 6px;
  min-height: 27px;
}
.settings .section-title small {
  margin-inline-end: auto;
}
.settings .member-row .person label,
.settings .member-row .repo-row {
  white-space: normal;
  overflow-wrap: anywhere;
}
.settings .person small.missing {
  color: var(--ap-wait);
}
.settings .person .ico,
.settings .person .repo-row svg {
  flex: none;
}
.settings .dock-actions {
  flex: none;
  padding: 6px 13px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  color: var(--ap-dim);
}
.settings footer .discard {
  color: var(--ap-bad);
}
.settings footer:not(.dock-actions) .discard {
  margin-inline-end: auto;
}
.settings :is([data-slot='button'], [data-slot='checkbox']):focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}
</style>
