<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, CircleCheck, LoaderCircle } from '@lucide/vue'
import type { PathIssueCode } from '@yss/protocol/contracts/project-path-check'
import type { PathCheck } from '../hooks/useProjectPathCheck'
import { roleLabel } from './preparation-project'

const props = defineProps<{ check: PathCheck; role?: string; targetId?: string }>()
defineEmits<{ use: [path: string]; choose: [] }>()
const causes: Record<PathIssueCode, string> = {
  PARENT_GIT: '上级目录是 Git 仓库，请选择仓库外的存放位置。',
  SUBMODULE: '目标涉及 Git 子模块，请更换位置。',
  TRACKED: '该目录已由频道登记工程跟踪，请另选位置。',
  NAME_MISMATCH: '请保留完整工程目录名，由项目标识加 -spec、-backend 或 -frontend 组成。',
  MISSING_PARENT: '存放目录不存在，请选择已有目录。',
  UNSAFE_PATH: '需要可用的绝对路径，请避开受保护目录和符号链接。',
  OCCUPIED: '目标已有文件，请更换位置或复用已有 Git 仓库。',
  OVERLAP: '工程目录不能重复、相互嵌套或共用同一 Git 仓库。',
  INTO_EMPTY_NESTED: '在已有空目录生成脚手架时，请选择父仓库外的独立位置。',
  INVALID_REUSE: '复用需要已有提交的独立 Git 仓库。',
  UNAVAILABLE: '无法访问该目录，请核对本机权限或另选位置。',
  GIT_STATE: '无法在当前 Git 状态下新建工程，请核对仓库或更换位置。',
}
const issues = computed(() => (props.check.result?.issues ?? []).filter(i =>
  props.role ? i.roles.length === 1 && i.roles[0] === props.role : i.roles.length > 1))
const head = { commit: '有可用提交', unborn: '尚无提交', unknown: '无法核实提交' }
const suggestion = computed(() => props.check.first)
function focus() {
  if (props.targetId) document.getElementById(props.targetId)?.focus()
}
</script>

<template>
  <div v-if="!role || issues.length" class="path-feedback" :class="{ shared: !role, conflict: issues.length || check.problem }" aria-live="polite">
    <template v-if="!role">
      <span v-if="check.legacy">当前服务不支持目录预检，请更新服务或通过预览核对。</span>
      <span v-else-if="check.problem" class="line">
        <CircleAlert />{{ check.problem }}<button type="button" @click="check.retry()">重试检查</button>
      </span>
      <span v-else-if="check.checking && !check.result" class="line"><LoaderCircle class="animate-spin" />正在检查目录…</span>
      <span v-else-if="check.result?.state === 'ready'" class="line"><CircleCheck />目录检查通过，可继续预览。</span>
      <span v-else-if="check.result?.state === 'blocked' && !issues.length" class="line"><CircleAlert />请调整下方标记的工程目录。</span>
      <span v-else-if="check.parentChecked">位置可选，填好仓名后将检查各工程路径。</span>
    </template>
    <div v-for="issue in issues" :key="issue.code + issue.ancestor" class="message">
      <div class="line">
        <CircleAlert /><strong v-if="!role">{{ issue.roles.map(r => roleLabel[r]).join('、') }}</strong>
        {{ causes[issue.code] }}
        <button v-if="role" type="button" @click="focus">调整路径</button>
      </div>
      <div v-if="issue.ancestor" class="ancestor">
        {{ issue.ancestor }}
        <span v-if="issue.parentInfo"> · {{ issue.parentInfo.marker }} · {{ head[issue.parentInfo.head] }}</span>
      </div>
    </div>
    <div v-if="issues.length || (!role && check.canSwitch && (suggestion || check.problem || check.blocked))" class="actions">
      <button v-if="!role && suggestion" type="button" class="apply" :title="suggestion.parent" @click="$emit('use', suggestion.parent)">
        使用 <span class="truncate">{{ suggestion.parent }}</span>（更新 {{ suggestion.changes.length }} 个工程）
      </button>
      <button v-if="!role && check.canSwitch" type="button" @click="$emit('choose')">重新选择</button>
      <button v-if="issues.some(i => i.ancestor && !i.parentInfo && ['PARENT_GIT','SUBMODULE'].includes(i.code))"
        type="button" :disabled="check.checking" @click="check.inspect()">检查父仓库</button>
    </div>
  </div>
</template>

<style scoped>
.path-feedback {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; margin-block: 5px;
  font-size: 12px; line-height: 1.5; color: var(--brand-color-text-secondary); min-width: 0;
}
.shared { min-height: 24px; align-content: center; }
.conflict { padding: 8px 10px; border-radius: 6px; background: color-mix(in srgb, var(--brand-color-error-active) 6%, transparent); }
.message, .conflict > .line { color: var(--brand-color-error-active); }
.ancestor { padding-inline-start: 21px; color: var(--brand-color-text-secondary); overflow-wrap: anywhere; }
.line, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 7px; }
.line svg { width: 14px; height: 14px; flex: none; }
.actions { gap: 6px 12px; }
button { font-weight: 500; color: var(--yss-color-primary-control); cursor: pointer; min-height: 24px; text-align: left; overflow-wrap: anywhere; }
button:hover { text-decoration: underline; }
.apply { display: flex; align-items: center; gap: 4px; min-width: 0; max-width: calc(100% - 66px); padding: 2px 7px; white-space: nowrap; background: color-mix(in srgb, currentColor 7%, transparent); border-radius: 5px; }
</style>
