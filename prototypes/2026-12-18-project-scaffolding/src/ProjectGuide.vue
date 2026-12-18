<script setup lang="ts">
import { computed } from 'vue'
import { Network, MousePointerClick, UsersRound, FolderOpen, CircleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { product, active, repoName, labels, choices, reuse, legacy, step, paused, unknown } from './model'
import ProjectArt from './ProjectArt.vue'

defineProps<{ expanded: number[] }>()
defineEmits<{ inspect: [role: number] }>()
const children = computed(() => active.value.slice(1))
const guide = computed(() => {
  if (unknown.value) return '请先核对回执，再决定是否继续。'
  if (paused.value) return '只补装中断的技能，保留已生成的源码。'
  if (legacy.value) return '仅补本机绑定，保留现有源码与资料。'
  if (active.value.every((i) => choices.value[i] === reuse)) return '登记和绑定已有工程，保留原文件。'
  return '生成所选文件，核对工程与本机绑定。'
})
</script>

<template>
  <aside id="project-relation" class="guide-pane" aria-label="工程关系与后续操作">
    <div class="guide-sheet">
      <div class="eyebrow">
        <Network aria-hidden="true" />
        工程关系
      </div>
      <h2>{{ product.trim() }}</h2>
      <figure class="relation-picture">
        <div class="topology">
          <Button
            v-for="i in active"
            :key="i"
            variant="ghost"
            class="graph-node"
            :class="[
              'role-' + i,
              { root: i === 0, solo: children.length === 1 && i > 0, highlighted: expanded.includes(i) },
            ]"
            :aria-label="'查看' + labels[i] + '工程详情 ' + repoName(i)"
            :aria-controls="'change-' + i"
            @click="$emit('inspect', i)"
          >
            <ProjectArt :role-index="i" />
            <strong>{{ repoName(i) }}</strong>
            <span>{{ i === 0 ? 'Spec · 产品 Home' : labels[i] }}</span>
          </Button>
          <svg
            v-if="children.length"
            class="branches"
            viewBox="0 0 256 38"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <g stroke="#83a0d9" stroke-width="1.6" fill="none">
              <path v-if="children.length === 2" d="M128 3V17 M64 35V25Q64 17 72 17H184Q192 17 192 25V35" />
              <path v-else d="M128 3V35" />
              <circle cx="128" cy="4" r="3" fill="white" />
              <circle
                v-for="x in children.length === 2 ? [64, 192] : [128]"
                :key="x"
                :cx="x"
                cy="34"
                r="2.5"
                fill="#83a0d9"
              />
            </g>
          </svg>
        </div>
        <figcaption>
          <MousePointerClick aria-hidden="true" />
          点击工程图标，查看变更详情
        </figcaption>
      </figure>
      <h3 class="after-title">接下来会发生什么</h3>
      <ol class="next-actions">
        <li>
          <span :class="{ attention: paused }">
            <CircleAlert v-if="paused" />
            <FolderOpen v-else />
          </span>
          <div>
            <strong>
              {{
                paused
                  ? unknown
                    ? '核对结果'
                    : '继续未完成项'
                  : step === 2
                    ? '准备工程'
                    : legacy
                      ? '确认补齐'
                      : '确认准备工程'
              }}
            </strong>
            <p>{{ guide }}</p>
          </div>
        </li>
        <li>
          <span><UsersRound /></span>
          <div>
            <strong>核对分工，再创建频道</strong>
            <p>频道保留为草稿，成员权限仍为只读。</p>
          </div>
        </li>
      </ol>
    </div>
  </aside>
</template>
