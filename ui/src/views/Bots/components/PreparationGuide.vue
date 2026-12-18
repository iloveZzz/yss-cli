<script setup lang="ts">
import { computed } from 'vue'
import { MousePointerClick, Network, ShieldCheck, FolderOpen, UsersRound } from '@lucide/vue'
import ProjectArt from './ProjectArt.vue'

const props = defineProps<{
  items: { role: string; root: string; mode: string }[]
  scope?: string
  title?: string
  review?: boolean
  expanded?: Record<string, boolean>
  busy?: boolean
}>()
defineEmits<{ inspect: [role: string] }>()
const labels: Record<string, string> = {
  ddd7: '七模块 DDD',
  ddd: '六模块 DDD',
  mvc: '分层 MVC',
  vue: 'Vue 3',
  reuse: '复用已有',
  resources: '仅工程资源',
  git: '仅 Git',
  none: '仅工程资源',
}
const selected = computed(() => props.items.filter((t) => t.mode !== 'skip'))
const backend = computed(() => selected.value.find((t) => t.role === 'backend')?.mode)
const modules = computed(() =>
  backend.value === 'mvc'
    ? ['Server', 'Service', 'Repository']
    : backend.value === 'ddd' || backend.value === 'ddd7'
      ? [
          'Client',
          'Domain',
          'Application',
          'Infrastructure',
          'Adapter',
          'Bootstrap',
          ...(backend.value === 'ddd7' ? ['ACL'] : []),
        ]
      : [],
)
</script>
<template>
  <aside class="guide" aria-label="工程关系与后续操作">
    <div class="caption"><Network :size="15" />工程关系</div>
    <h3>{{ title?.trim() || '项目结构预览' }}</h3>
    <div class="repos">
      <button
        v-for="item in selected"
        :key="item.role"
        type="button"
        class="repo"
        :class="{ root: item.role === 'spec', solo: selected.length === 2, active: expanded?.[item.role] }"
        :aria-label="(review ? '查看变更详情 ' : '定位工程 ') + (item.root || item.role)"
        :disabled="busy"
        @click="$emit('inspect', item.role)"
      >
        <ProjectArt :role-index="item.role === 'spec' ? 0 : item.role === 'backend' ? 1 : 2" />
        <strong :title="item.root">{{
          item.root.split(/[\\/]/).filter(Boolean).at(-1) ||
          { spec: '产品 Home', backend: '后端', frontend: '前端' }[item.role]
        }}</strong>
        <span>{{
          item.role === 'spec' ? (item.mode === 'reuse' ? '复用 Home' : 'Spec · 产品 Home') : labels[item.mode]
        }}</span>
      </button>
      <svg
        v-if="selected.length > 1"
        class="branches"
        aria-hidden="true"
        viewBox="0 0 256 33"
        preserveAspectRatio="none"
      >
        <g stroke="currentColor" stroke-width="1.6" fill="none">
          <path
            :d="selected.length === 3 ? 'M128 3V15 M64 30V23Q64 15 72 15H184Q192 15 192 23V30' : 'M128 3V30'"
          />
          <circle cx="128" cy="3" r="2.5" />
          <circle
            v-for="x in selected.length === 3 ? [64, 192] : [128]"
            :key="x"
            :cx="x"
            cy="30"
            r="2"
            fill="currentColor"
          />
        </g>
      </svg>
    </div>
    <p class="caption hint">
      <MousePointerClick :size="15" />点击图标{{ review ? '查看变更详情' : '定位工程配置' }}
    </p>
    <div v-if="modules.length" class="module-list">
      <strong>{{ labels[backend!] }} · 模块范围</strong>
      <div class="tags">
        <span v-for="m in modules" :key="m">{{ m }}</span>
      </div>
      <p v-if="backend !== 'mvc'">
        Web 位于 Adapter 下。<template v-if="backend === 'ddd7'">ACL 仅建空骨架，未实现业务权限。</template>
      </p>
    </div>
    <div class="next">
      <div>
        <FolderOpen :size="16" /><span
          ><strong>产品资料</strong
          >{{
            selected[0]?.mode === 'reuse'
              ? '保留原有资料与历史。'
              : scope
                ? '范围来自本次输入，不计入正式规格。'
                : '范围待定义，不生成示例规格。'
          }}</span
        >
      </div>
      <div>
        <UsersRound :size="16" /><span
          ><strong>频道分工</strong>Spec 和测试跟随 Home，未选岗位不分配工程。</span
        >
      </div>
      <div>
        <ShieldCheck :size="16" /><span
          ><strong>仅在本机准备</strong>不推送，不扩大成员权限。频道另行确认创建。</span
        >
      </div>
    </div>
  </aside>
</template>
<style scoped>
.guide {
  background: color-mix(in srgb, var(--yss-color-primary-control) 4%, transparent);
  padding: 18px 16px;
  min-width: 0;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  line-height: 1.55;
  border-inline-start: 1px solid var(--yss-colors-border);
}
.caption,
.next > div,
.tags {
  display: flex;
  gap: 7px;
  align-items: center;
}
.caption {
  font-weight: 550;
}
.hint {
  font-size: 11px;
  justify-content: center;
  margin: 10px 0;
  font-weight: 400;
}
.guide h3 {
  font-size: 16px;
  font-weight: 650;
  margin: 8px 0 12px;
  color: var(--brand-color-text);
}
.repos {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
}
.repo {
  display: grid;
  justify-items: center;
  gap: 1px;
  min-width: 0;
  border-radius: 8px;
  padding: 5px 3px;
  cursor: pointer;
  align-content: start;
}
.repo:hover,
.repo.active {
  background: color-mix(in srgb, var(--yss-color-primary-control) 8%, transparent);
}
.repo:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
}
.repo.root,
.repo.solo {
  grid-column: 1/-1;
}
.repo.root {
  grid-row: 1;
}
.branches {
  grid-area: 2/1/3/-1;
  width: 100%;
  height: 30px;
  color: #83a0d9;
}
.repo-art {
  width: 68px;
  height: auto;
}
.root .repo-art {
  width: 78px;
}
strong {
  display: block;
  color: var(--brand-color-text);
  font-size: 12px;
  font-weight: 600;
}
.repo strong {
  overflow-wrap: anywhere;
  max-width: 100%;
  min-width: 0;
}
.module-list,
.next {
  border-top: 1px solid var(--yss-colors-border);
  padding: 13px 0 10px;
}
.tags {
  flex-wrap: wrap;
  gap: 4px;
  margin: 7px 0;
}
.tags span {
  background: var(--brand-color-bg-layout);
  border: 1px solid var(--yss-colors-border);
  border-radius: 4px;
  padding: 1px 5px;
  font-size: 11px;
}
.next {
  display: grid;
  gap: 12px;
}
.next > div {
  align-items: flex-start;
}
.next svg {
  flex: none;
  margin-top: 2px;
  color: var(--yss-color-primary-control);
}
@media (max-width: 999px) {
  .guide {
    border: 0;
    border-top: 1px solid var(--yss-colors-border);
  }
  .repos,
  .module-list,
  .next {
    max-width: 420px;
    margin: auto;
  }
  .repo-art,
  .root .repo-art {
    width: 54px;
  }
}
</style>
