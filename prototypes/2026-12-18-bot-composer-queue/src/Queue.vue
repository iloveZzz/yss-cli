<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import {
  ListOrdered,
  ChevronDown,
  GripVertical,
  ArrowUp,
  ArrowDown,
  PenLine,
  Undo2,
  Zap,
  Ellipsis,
  Signpost,
} from '@lucide/vue'
import { Button as B } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Popup,
  DropdownMenuItem as Option,
} from '@/components/ui/dropdown-menu'
import {
  room,
  canSteer,
  eligible,
  busy,
  describe,
  request,
  append,
  toName,
  remove,
  type Entry,
  focusDraft,
} from './model'
const list = computed(() => room.value.entries)
const dragging = ref<number>()
const editing = ref<number>()
const text = ref('')
const changed = ref('')
function edit(x: Entry) {
  editing.value = x.id
  text.value = x.text
  changed.value = ''
  nextTick(() => document.querySelector<HTMLTextAreaElement>('#edit')?.focus())
}
function close(id: number) {
  editing.value = undefined
  nextTick(() => document.getElementById('edit-' + id)?.focus())
}
function save(x: Entry) {
  if (!text.value.trim() && !x.pic && !x.skill) {
    changed.value = '消息不能为空。'
    return
  }
  if (x.legacy && text.value.trim().length > 2000) {
    changed.value = '旧补充最多 2000 字，原文未改。'
    return
  }
  if (
    text.value.match(/@(Java 后端|需求分析|前端开发|测试验收)/g)?.join() !==
    x.text.match(/@(Java 后端|需求分析|前端开发|测试验收)/g)?.join()
  ) {
    changed.value = '编辑只改正文。要更换点名对象，请撤回后重新发送。'
    return
  }
  if (/^(请)?(停止修改文件|停止写入|停写)[。！! ]*$/.test(text.value.trim())) {
    changed.value = '停写请使用主输入框立即提交。'
    return
  }
  x.text = text.value.trim()
  x.auto = false
  close(x.id)
}
function move(from: number | undefined, to: number) {
  if (
    from === undefined ||
    from === to ||
    from < 0 ||
    to < 0 ||
    to >= list.value.length ||
    editing.value !== undefined
  )
    return
  list.value.forEach((e) => (e.auto = false))
  const x = list.value.splice(from, 1)[0]
  list.value.splice(to, 0, x)
  dragging.value = undefined
  nextTick(() => document.getElementById('handle-' + x.id)?.focus())
}
function withdraw(x: Entry) {
  remove(x)
  if (!list.value.length) focusDraft()
}
</script>
<template>
  <Collapsible v-model:open="room.expanded" class="queue-shelf shelf" :data-open="room.expanded">
    <CollapsibleTrigger as-child>
      <B class="queue-trigger summary" variant="ghost"
        ><ListOrdered /><b>{{ busy ? '待发送' : '待继续' }} {{ list.length }}</b>
        <span class="snippet"
          >{{
            list[0].kept ? '已保留 · ' : list[0].legacy ? '旧补充 · ' : list[0].auto ? '自动只读一次 · ' : ''
          }}{{ toName(list[0]) }} · {{ describe(list[0]) }}</span
        >
        <span>{{ room.expanded ? '收起' : '展开' }}</span><ChevronDown :class="{ flip: room.expanded }"
      /></B>
    </CollapsibleTrigger>
    <CollapsibleContent class="shelf-body">
      <ol>
        <li
          v-for="(x, i) in list"
          :key="x.id"
          @dragover.prevent
          @drop.prevent="move(dragging, i)"
          :class="{ dragging: dragging === i }"
        >
          <div class="queued-line">
            <B
              variant="ghost"
              :id="'handle-' + x.id"
              class="icon grab"
              :draggable="editing === undefined"
              @dragstart="
                (event: DragEvent) => {
                  dragging = i
                  event.dataTransfer?.setData('text/plain', String(i))
                }
              "
              @dragend="dragging = undefined"
              :aria-label="'第 ' + (i + 1) + ' 条，方向键排序'"
              title="拖动或按上下键排序"
              @keydown.up.prevent="move(i, i - 1)"
              @keydown.down.prevent="move(i, i + 1)"
              @click="($event.currentTarget as HTMLElement).focus()"
              ><GripVertical
            /></B>
            <img v-if="x.pic" :src="x.pic" class="thumb" alt="待发送图片" />
            <div class="queued-copy">
              <small
                >{{ i + 1 }} · {{ toName(x) }}{{ x.legacy ? ' · 旧补充，只读' : ''
                }}{{ x.kept ? ' · 已保留' : x.auto ? ' · 自动只读一次' : '' }}</small
              >
              <p>{{ describe(x) }}</p>
            </div>
            <div class="rail queue-controls" v-if="editing === undefined">
              <B
                variant="ghost"
                class="tiny"
                v-if="!busy"
                :disabled="i !== 0 || !!room.pending"
                @click="request('run', x)"
                >{{ x.legacy ? '只读发送' : '继续' }}</B
              >
              <B
                variant="ghost"
                class="icon"
                :id="'edit-' + x.id"
                :aria-label="'编辑第 ' + (i + 1) + ' 条'"
                title="编辑"
                @click="edit(x)"
                ><PenLine
              /></B>
              <B
                variant="ghost"
                class="icon"
                :aria-label="'撤回第 ' + (i + 1) + ' 条'"
                title="撤回"
                @click="withdraw(x)"
                ><Undo2
              /></B>
              <Menu
                ><Trigger as-child
                  ><B variant="ghost" class="icon" :aria-label="'第 ' + (i + 1) + ' 条更多操作'"
                    ><Ellipsis /></B
                ></Trigger>
                <Popup align="end" side="top" class="popup">
                  <Option :disabled="!i" @select="move(i, i - 1)"><ArrowUp />上移</Option>
                  <Option :disabled="i === list.length - 1" @select="move(i, i + 1)"
                    ><ArrowDown />下移</Option
                  >
                  <Option
                    v-if="busy"
                    :disabled="!canSteer || !eligible(x) || x.kept || x.legacy"
                    @select="append(x, x)"
                    ><Zap />立即追加</Option
                  >
                  <Option
                    v-if="busy"
                    :disabled="!!room.pending || x.legacy || x.kept"
                    @select="request('interrupt', x)"
                    ><Signpost />中止并发送</Option
                  >
                </Popup>
              </Menu>
            </div>
          </div>
          <div v-if="editing === x.id" class="editing">
            <Textarea
              id="edit"
              v-model="text"
              rows="2"
              aria-label="修改待发消息"
              @keydown.esc="close(x.id)"
            />
            <div class="rail">
              <span role="alert">{{ changed }}</span><span class="spacer" /><B
                variant="ghost"
                @click="close(x.id)"
                >取消</B
              ><B class="primary" @click="save(x)">保存</B>
            </div>
          </div>
        </li>
      </ol>
      <p class="queue-tip">
        {{
          busy
            ? '拖动或用上下键调整顺序。已收下的消息尚未开始执行。'
            : '按顺序逐条确认，继续前将重新核对接收人。'
        }}
      </p>
    </CollapsibleContent>
  </Collapsible>
</template>
