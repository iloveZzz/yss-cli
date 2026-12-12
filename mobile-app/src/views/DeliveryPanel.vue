<script setup lang="ts">
import { computed } from 'vue'
import { FolderGit2, ShieldCheck, RefreshCw } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { row, rows, str, name, stateText } from '@/stores/mobile-data'
import { deliveryReason } from '@/stores/delivery'
import Panel from '@/ui/Panel.vue'
import Control from '@/ui/Control.vue'
defineEmits<{ close: [] }>()
const hub = useMobileHubStore()
const service = hub.delivery
const d = service.state
const h = computed(() => hub.hosts[d.host])
const bots = computed(() => h.value?.botsCatalog?.assistants.filter((a) => !a.archived) ?? [])
const independent = computed(() => d.items.some((i) => i.independentReview && d.chosen.includes(str(i.id))))
const trace = computed(() => service.traces[d.host])
const plan = computed(() => row(d.preview.plan))
const draft = computed(() => row(row(d.view.scope).draft))
const attempts = computed(() => rows(d.view.rounds))
const candidate = computed(() => row(d.view.candidate))
const blocked = computed(() => !!d.busy || !!trace.value || !!deliveryReason(h.value) || d.stale)
const error = computed(() => d.error || str(d.view.blocked) || deliveryReason(h.value))
</script>
<template>
  <Panel v-if="h" :title="d.id ? '工程交付' : '新建交付'" @close="$emit('close')">
    <div class="row">
      <FolderGit2 /><strong class="grow">{{ h.profile.hostAlias }} · {{ h.profile.shortFingerprint }}</strong>
      <Control
        variant="ghost"
        v-if="d.id"
        class="icon"
        aria-label="更新进度"
        :disabled="!!d.busy"
        @click="service.check"
        ><RefreshCw
      /></Control>
    </div>
    <fieldset v-if="!d.id" class="stack" :disabled="blocked">
      <label class="field"
        >采用的 Spec<select
          :value="d.spec"
          @change="service.source(($event.target as HTMLSelectElement).value)"
        >
          <option value="">选择规格</option>
          <option v-for="spec in h.specs" :key="str(spec.id)" :value="str(spec.id)">
            {{ spec.title || spec.name || spec.id }}
          </option>
        </select></label
      >
      <small v-if="!h.specs.length">当前主机没有可用规格，请先在工作台采用 Spec。</small>
      <template v-if="d.source.version">
        <small>采用版本 · {{ d.source.version }}</small>
        <div>
          <strong>验收项</strong>
          <label class="check" v-for="i in d.items" :key="str(i.id)"
            ><input type="checkbox" :value="i.id" v-model="d.chosen" :disabled="!!i.mandatory" />{{ i.text }}
            {{ i.mandatory ? '（必选）' : '' }}</label
          >
        </div>
        <label class="field"
          >目标工程<select v-model="d.project">
            <option value="">选择工程</option>
            <option
              v-for="p in h.projects.filter((p) => p.active !== false)"
              :key="str(p.id)"
              :value="str(p.id)"
            >
              {{ p.name }}
            </option>
          </select></label
        >
        <label class="field"
          >实现助手<select v-model="d.assistant">
            <option value="">选择助手</option>
            <option v-for="bot in bots" :key="str(bot.id)" :value="str(bot.id)">
              {{ name(bot) }} · {{ row(bot.settings).title }}
            </option>
          </select></label
        >
        <label class="field">本轮目标<textarea rows="2" v-model="d.goal" /></label>
        <label class="field">预期交付物<input v-model="d.deliverable" /></label>
        <label class="field"
          >执行范围<textarea v-model="d.paths" rows="2" placeholder="每行一个工程内的相对路径" />
        </label>
        <template v-if="independent">
          <label class="field"
            >独立复核助手<select v-model="d.reviewer">
              <option value="">选择其他助手</option>
              <option
                v-for="bot in bots.filter((b) => b.id !== d.assistant)"
                :key="str(bot.id)"
                :value="str(bot.id)"
              >
                {{ name(bot) }}
              </option>
            </select></label
          >
          <label class="field">复核问题<input v-model="d.question" /></label>
        </template>
        <Control :disabled="!d.chosen.length" @click="service.save">核验并保存草稿</Control>
      </template>
    </fieldset>
    <template v-else-if="d.view.id">
      <div class="stack">
        <strong>{{ d.source.title }}</strong>
        <small>采用版本 · {{ d.source.version }}</small>
        <p role="status">{{ d.progress }}</p>
        <p>{{ draft.goal }}</p>
        <small>交付物 · {{ draft.deliverable }}</small>
        <details>
          <summary>目标与验收项</summary>
          <p>
            {{ row(row(row(d.view.scope).implement).checkout).name }} ·
            {{ name(bots.find((b) => b.id === row(draft.implement).assistantId)) }}
          </p>
          <p v-for="i in rows(row(d.view.scope).items)" :key="str(i.id)">{{ i.text }}</p>
        </details>
        <div v-for="r in attempts" :key="str(r.id)" :class="{ hint: r.requestId === d.request }">
          {{ r.edit ? '本轮编辑' : '只读' }} ·
          {{
            row(r.job).dispatchUncertain
              ? '派发待核对'
              : r.withdrawn
                ? '未受理'
                : r.job
                  ? stateText(row(r.job).status)
                  : '等待确认'
          }}
          <small v-if="row(r.job).id">任务 {{ row(r.job).id }}</small>
          <p v-if="row(row(r.job).error).message">{{ row(row(r.job).error).message }}</p>
        </div>
      </div>
      <template
        v-if="
          !d.view.blocked && !d.stale && !trace && ['draft', 'returned', 'review'].includes(str(d.view.status))
        "
      >
        <template v-if="d.preview.previewDigest">
          <div class="stack scope-card">
            <strong>{{ d.edit ? '本轮可写目录' : '只读资料范围' }}</strong>
            <p>{{ row(plan.project).name }} · {{ row(plan.round).assistantName }}</p>
            <small>基线 {{ plan.baseline }}</small
            ><small>分支 {{ d.edit ? candidate.branch : row(plan.project).branch }}</small>
            <p v-if="d.edit">隔离工作区 {{ plan.candidatePath }}</p>
            <code class="code">{{ (plan.paths as string[]).join('\n') || '全工程只读' }}</code>
            <details>
              <summary>查看派发内容</summary>
              <p>{{ plan.prompt }}</p>
            </details>
          </div>
          <Control :disabled="blocked" @click="service.send"
            ><ShieldCheck />{{ d.edit ? '单独授权本轮编辑并派发' : '核验并只读派发' }}</Control
          >
          <Control
            variant="ghost"
            :disabled="!!d.busy"
            @click="() => {
              d.preview = {}
              d.edit = false
            }"
            >返回修改模式</Control
          >
        </template>
        <template v-else>
          <label class="check"
            ><input type="checkbox" v-model="d.edit" :disabled="blocked" />允许本轮编辑</label
          >
          <small>{{
            d.edit ? '先准备隔离工作区，核对范围后单独授权。' : '默认只读，派发前可核对任务内容。'
          }}</small>
          <Control :disabled="blocked" @click="service.prepare">{{
            d.edit ? '准备工作区并预览' : '预览只读任务'
          }}</Control>
        </template>
      </template>
      <small>正式签收请回到桌面工作台。</small>
    </template>
    <p v-if="d.busy" role="status">{{ d.busy }}…</p>
    <p v-if="error" role="alert" class="hint">{{ error }}</p>
    <p v-if="hub.globalError" role="alert">{{ hub.globalError }}</p>
    <Control v-if="trace && !d.busy" variant="outline" @click="service.open(d.host, trace.id)"
      >核对原请求</Control
    >
  </Panel>
</template>
