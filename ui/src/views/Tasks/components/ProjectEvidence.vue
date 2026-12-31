<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { ArrowUpRight, ChevronDown, CircleAlert, CircleCheck, Files, History } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { localTime } from '@/features/acceptance-board'
import { expectedResult } from '@yss/protocol/acceptance-criteria'
import { maxReviewSelection, type MeasurementDecision, type ProjectCheck, type ProjectReview, type ReviewChoice } from '@yss/protocol/board-progress'
import type { Reader } from '@/services/spec-reader'
import EvidenceDigest from './EvidenceDigest.vue'
import { reviewSummary } from '../schemas/review-summary'
import TrialDetails from './TrialDetails.vue'

const props = defineProps<{ groups: ProjectReview[]; reader: Reader; busy: boolean; recheck?: Set<string> }>()
const emit = defineEmits<{
  review: [choice: ReviewChoice]
  source: [spec: string, clause: string, fact: string]
}>()
const review = useTemplateRef('review')
const selected = ref<string[]>([])
const drafts = ref<Record<string, string>>({})
function sourceName(text: string) {
  const split = text.lastIndexOf(' · .yss/spec-evidence/')
  return split < 0 ? { project: '', path: text } : { project: text.slice(0, split), path: text.slice(split + 3) }
}
type VersionCheck = Pick<ProjectCheck, 'verified' | 'issue' | 'deployment'>
function versionNote(check: VersionCheck) {
  if (check.issue) return
  const runtime = check.verified?.runtime
  if (!runtime) return check.verified?.contract ? '仅核对仓库契约，运行版本未核实' : '运行版本和契约未核实'
  const count = runtime.endpoints === 2 ? '双端' : runtime.endpoints + ' 端'
  const bindings = runtime.implementations ? ' · ' + runtime.implementations + ' 个实现' : ''
  const state = check.deployment ? '部署已核对' : '运行已核对，部署未核实'
  return count + state + ' · ' + runtime.operation + ' · ' + runtime.outputs + ' 项产物' + bindings
}
function commonVersion(checks: VersionCheck[]) {
  const first = checks[0]
  if (first && checks.every(c => !c.issue && c.verified?.contract === first.verified?.contract &&
      JSON.stringify(c.deployment) === JSON.stringify(first.deployment) &&
      c.verified?.runtime?.compared === first.verified?.runtime?.compared && versionNote(c) === versionNote(first))) return first
}
function contractLabel(check: VersionCheck) {
  return check.verified?.runtime?.compared ? '字段与生成来源一致 · 服务端摘要' : '各端契约摘要一致'
}
const sources = computed(() => {
  const facts = new Map(props.reader.evidence.map(f => [f.id, f]))
  const clauses = new Map(props.reader.acs.map(c => [c.id, c]))
  const order = new Map(props.reader.acs.map((c, i) => [c.id, i]))
  return props.groups.map(group => {
    const operations = group.operations.map(op => {
      const checks = op.checks.map(item => {
        const ac = clauses.get(item.clause)
        const fact = facts.get(item.fact)
        const previous = item.previous.map(p => ({ ...p, original: facts.get(p.fact) }))
        const version = item.reusedFrom?.version ?? props.reader.version
        const missing = !ac || !props.reader.version ||
          (item.localTrial ? !item.reviewedAt || item.localTrial.state!=='ready' : fact?.version !== version) ||
          previous.some(p => p.original?.version !== version)
        return { ...item, ac, expected: ac && expectedResult(ac), fact, previous, revision: group.revision,
          joint: item.selectableTogether ? group.combined ?? group.revision : item.repairGroup,
          issue: item.issue || (missing ? '请刷新后核对原记录。' : '') }
      })
      const shared = op.scope === '跨端联调' ? commonVersion(checks) : undefined
      const deployments = shared ? [shared.deployment] : checks.map(c => c.deployment)
      return { ...op, checks, shared, deployments: [...new Map(deployments.flatMap(d =>
        d ? [[JSON.stringify(d), d] as const] : [])).values()] }
    })
    const first = operations[0]?.checks[0]
    const compact = operations.length === 1 && operations[0].checks.length === 1 && !first.reusedFrom &&
      (first.localTrial || first.fact?.kind === '原件标注 · 本人复验') && operations[0].id === first.record &&
      !operations[0].deployments.length && !operations[0].files?.length &&
      (operations[0].scope === '本地交互' || operations[0].scope === '真实服务')
    return { group, source: sourceName(group.source), operations, origin: first?.reusedFrom, compact,
      position: order.get(first?.clause) ?? Number.MAX_SAFE_INTEGER }
  }).sort((a,b) => a.position - b.position)
})
const all = computed(() => sources.value.flatMap(s => s.operations.flatMap(op => op.checks)))
const summary = computed(() => reviewSummary(all.value, props.recheck))

// Keep unsent feedback when a sibling changes. Never carry a draft to a
// different measurement or keep showing it after successful submission.
watch(all, (rows, previous) => {
  const prior = new Map(previous.map(row => [row.clause, row]))
  for (const [id, draft] of Object.entries(drafts.value)) {
    const row = rows.find(item => item.clause === id)
    if (!row?.reviewedAt || row.reviewedAt !== prior.get(id)?.reviewedAt ||
        row.experience?.notes?.at(-1)?.observation === draft.trim()) delete drafts.value[id]
  }
})
const ready = computed(() => all.value.filter(c => !c.issue && !c.reviewedAt))
const hasBatch = computed(() => ready.value.some(c => !!c.joint))
// An edition or group can stay the same while the reader loses a source.
watch([() => props.groups.map(g => g.revision).join(','), () => ready.value.map(row => row.clause).join(',')],
  () => { selected.value = [] })
const accepted = computed(() => all.value.filter(c => !c.issue && c.reviewedAt).length)
const chosen = computed(() => ready.value.filter(c => selected.value.includes(c.clause)))
const gaps = computed(() => {
  const reasons = new Map<string, string[]>()
  for (const row of all.value) {
    if (props.recheck?.has(row.clause)) continue
    const reason = row.issue || (row.needsRetest ? '已列为单独补验。' : '')
    if (reason) reasons.set(reason, [...reasons.get(reason) ?? [], row.clause])
  }
  return [...reasons]
})
const activeBatch = computed(() => {
  if (chosen.value.length) return chosen.value[0].joint
  const groups = new Set(ready.value.flatMap(c => c.joint ? [c.joint] : []))
  return groups.size === 1 ? [...groups][0] : undefined
})
const eligible = computed(() => ready.value.filter(c => c.joint && c.joint === activeBatch.value))
const suggested = computed(() => eligible.value.slice(0, maxReviewSelection))
const full = computed(() => chosen.value.length === maxReviewSelection ||
  suggested.value.every(c => selected.value.includes(c.clause)))
const correcting = computed(() => !!eligible.value[0]?.repairGroup)
const reused = computed(() => chosen.value.filter(c => c.reusedFrom).length)
function toggleSuggested() {
  selected.value = full.value ? [] : [...new Set([...selected.value, ...suggested.value.map(c => c.clause)])].slice(0, maxReviewSelection)
}
function feedback(revision: string, id: string) {
  const observation = drafts.value[id]?.trim()
  if (observation && !props.busy)
    emit('review', { decision: 'feedback', revision, clauses: [id], observation })
}
function decide(decision: MeasurementDecision, revision: string, clauses: string[]) {
  if (!props.busy && clauses.length) emit('review', { decision, revision, clauses })
}
// Keep keyboard users on the next unresolved check, only after the server
// confirms this one. A refresh, withdrawal or rejection must not move focus.
const accepting = ref('')
function acceptOne(row: typeof all.value[number]) {
  accepting.value = row.clause
  decide('use', row.revision, [row.clause])
}
watch(() => props.busy, async busy => {
  if (busy || !accepting.value) return
  const id = accepting.value
  accepting.value = ''
  if (!all.value.some(c => c.clause === id && c.reviewedAt && !c.issue)) return
  await nextTick()
  const checks = [...review.value?.querySelectorAll<HTMLElement>('article.check') ?? []]
  const index = checks.findIndex(c => c.getAttribute('aria-label') === id)
  if (index < 0) return
  const next = [...checks.slice(index + 1), ...checks.slice(0, index)].find(c => c.querySelector('.accept-one:enabled'))
  const target = next?.querySelector<HTMLElement>('.accept-one') ?? review.value?.querySelector<HTMLElement>('.review-actions button:enabled') ??
    review.value?.closest('details')?.querySelector('summary')
  target?.focus({ preventScroll:true })
  const destination = next ?? target
  destination?.scrollIntoView({ block:'nearest' })
})
function accept() {
  const rows = chosen.value
  if (!rows.length || rows.length !== selected.value.length) return
  const first = rows[0]
  const same = rows.every(c => c.revision === first.revision)
  if (rows.length > 1 && (!first.joint || !rows.every(c => c.joint === first.joint))) return
  decide('use', same ? first.revision : first.joint!, rows.map(c => c.clause))
}

</script>

<template>
  <div ref="review" class="project-evidence">
    <p v-if="all.some(row => row.reusedFrom) || summary.experience" class="muted tabular-nums" role="status">
      <template v-if="summary.percent !== null">本任务可沿用 {{ summary.eligible }} 条上版实测，已采信 {{ summary.used }} 条（{{ summary.percent }}%）。</template>
      <template v-else-if="all.some(row => row.reusedFrom)">本任务暂无可核实的上版复用样本。</template>
      <template v-if="summary.excluded">{{ summary.excluded }} 条需核对或补验，未计入复用比例。</template>
      <template v-if="summary.experience">另有 {{ summary.experience }} 条已采信实测，尚无体验记录。</template>
    </p>
    <p v-if="ready.length" class="review-note">请对照预期与实测。采信后计入实测进度，体验与签收单独确认。</p>
    <p v-if="eligible.length > maxReviewSelection" class="muted">一次最多采信 {{ maxReviewSelection }} 条，确认后可继续核对其余条件。</p>
    <div v-if="gaps.length" class="review-gaps" aria-label="采信前核对">
      <strong>先核对缺口</strong>
      <p v-for="[reason, clauses] in gaps" :key="reason">{{ clauses.join('、') }} · {{ reason }}</p>
    </div>
    <template v-for="{ group, source, operations, origin, compact } in sources" :key="group.project + ':' + group.revision">
    <details v-if="!compact" class="review-source">
      <summary>
        <Files aria-hidden="true" />
        <strong>来源与受测文件</strong>
        <span v-if="source.project" class="source-project" :title="source.project">{{ source.project }}</span>
        <span class="file-count">{{ group.files.length ? '共用 '+group.files.length+' 个文件' : '分项列出' }}</span>
        <ChevronDown aria-hidden="true" />
      </summary>
      <div class="source-body">
        <div class="source-meta">
          <div class="manifest"><span>实测清单</span><p>{{ source.path }}</p></div>
          <EvidenceDigest v-if="origin" label="原件所属版本" :value="origin.version" />
          <EvidenceDigest v-if="reader.version" label="当前规格版本" :value="reader.version" />
          <p v-else class="warning">规格版本无法核实，请刷新后再核对。</p>
        </div>
        <div v-if="group.files.length" class="file-heading"><span>清单共用文件</span><span>SHA-256</span></div>
        <div class="file-list">
          <EvidenceDigest v-for="file in group.files" :key="file.path" file :label="file.path" :value="file.sha256" />
        </div>
      </div>
    </details>
    <section v-for="op in operations" :key="op.id" class="operation" :class="{compact}" :aria-label="compact ? op.scope : op.scope + ' ' + op.id">
      <details v-if="!compact" class="environment">
        <summary>
          <span class="op-title">
            <strong>{{ op.scope }}</strong><span>{{ op.id }}</span><span>{{ op.checks.length }} 条</span>
            <span v-if="op.shared">{{ versionNote(op.shared) }}</span>
          </span>
          <span class="op-more">环境与原件<ChevronDown aria-hidden="true" /></span>
        </summary>
        <div class="material">
          <div><b>实测环境</b><p>{{ op.environment }}</p></div>
          <div v-if="op.revisions.length" class="file-list">
            <b>本次核对</b>
            <EvidenceDigest v-for="revision in op.revisions" :key="revision.entry" :label="revision.entry" :value="revision.head" />
            <EvidenceDigest v-if="op.shared?.verified?.contract" :label="contractLabel(op.shared)" :value="op.shared.verified.contract" />
          </div>
          <div v-for="deployment in op.deployments" :key="JSON.stringify(deployment)" class="file-list">
            <b>部署观察 · {{ deployment.target }}</b>
            <template v-for="service in deployment.services" :key="service.entry">
              <EvidenceDigest :label="service.entry + ' · 发布 ' + service.revision + ' · ' + service.instances + ' 个实例'" :value="service.artifact" />
              <EvidenceDigest v-if="service.original" :label="service.entry + ' · 原受测提交'" :value="service.original" />
            </template>
          </div>
          <div v-if="op.files?.length" class="file-list">
            <b>本次操作共用文件</b>
            <EvidenceDigest v-for="file in op.files" :key="file.path" file :label="file.path" :value="file.sha256" />
          </div>
          <div v-if="op.artifacts.length" class="file-list">
            <b>本次操作共用原件</b>
            <EvidenceDigest v-for="file in op.artifacts" :key="file.path" file :label="file.path" :value="file.sha256" />
          </div>
        </div>
      </details>

      <article v-for="(row, index) in op.checks" :key="row.record+'-'+index" class="check"
        :class="{ picked: selected.includes(row.clause) }" :aria-label="row.clause">
        <div class="check-head">
          <label class="acb-line check-title">
            <CircleAlert v-if="row.issue" class="warning" aria-hidden="true" />
            <CircleCheck v-else-if="row.reviewedAt" class="accepted" aria-hidden="true" />
            <Checkbox v-else-if="row.joint" :disabled="busy || (!!chosen.length && (row.joint !== activeBatch || chosen.length >= maxReviewSelection) && !selected.includes(row.clause))" :model-value="selected.includes(row.clause)"
              :aria-label="'选取 '+row.clause"
              @update:model-value="value => selected = value === true ? [...selected,row.clause] : selected.filter(id => id !== row.clause)" />
            <span class="check-name"><strong>{{ row.ac?.title || row.clause }}</strong>
              <span v-if="row.ac?.title">{{ row.clause }}</span>
              <span v-if="compact">{{ op.scope }}</span>
            </span>
          </label>
          <span v-if="row.issue" class="warning">{{ recheck?.has(row.clause) ? '仅供对照' : '待核实' }}</span>
          <Button v-else-if="row.reviewedAt" variant="outline" :aria-label="'撤回 '+row.clause+' 采信'" :disabled="busy"
            @click="decide('withdraw',row.revision,[row.clause])">撤回本条采信</Button>
          <span v-else-if="row.needsRetest" class="warning">待单独补验</span>
          <Button v-else-if="!row.joint" variant="outline" class="accept-one" :aria-label="'采信 '+row.clause+' 实测'"
            :disabled="busy || !!chosen.length" @click="acceptOne(row)">采信本条</Button>
        </div>
        <p v-if="op.scope === '跨端联调' && !op.shared && !row.issue" class="muted">{{ versionNote(row) }}</p>
        <p v-if="!row.joint && !row.issue && !row.reviewedAt && chosen.length" class="muted">请先处理或取消已选项，再单独核对本条。</p>
        <p v-if="row.otherChanges && !row.issue && !row.reviewedAt" class="warning">
          {{ row.otherChanges }}确认不影响本条后再单独勾选。
        </p>
        <p v-if="row.reusedFrom" class="muted">
          来自 #{{ row.reusedFrom.number }} · 原版 {{ row.reusedFrom.version.slice(0, 12) }} ·
          {{ localTime(row.reusedFrom.at) }} 核对。{{ row.issue ? '原件供对照。' : row.reviewedAt ? '本版已复用。' : '请核对后再用于本版。' }}
        </p>
        <p v-if="row.commits" class="muted">
          原核对 {{ row.commits.original.slice(0, 12) }} · 当前 {{ row.commits.current.slice(0, 12) }} ·
          {{ row.reviewedAt ? '沿用原件' : '请核对受测范围' }}
        </p>
        <p v-if="row.repairGroup" class="muted">共用依据已补齐，业务观察未变。可合并核对本次整改。</p>
        <p v-else-if="row.priorReview?.changed" class="warning">
          {{ row.referenceChanged ? '相关引用已变，请复核适用规则。' : '上次核对后依据已变，请重新确认。' }}上次核对 · {{ localTime(row.priorReview.at) }}
        </p>
        <p v-else-if="row.reviewedAt && !row.issue" class="accepted">已采信 · {{ localTime(row.reviewedAt) }}</p>
        <p v-else-if="row.priorReview?.decision==='withdraw'" class="muted">已撤回采信 · {{ localTime(row.priorReview.at) }}</p>
        <p v-else-if="row.needsRetest" class="muted">如已核实原件，可单独采信本条。</p>
        <dl class="comparison">
          <template v-if="row.expected"><dt>预期</dt><dd>{{ row.expected }}</dd></template>
          <template v-if="row.fact"><dt>{{ row.issue ? '原记录' : '实测' }}</dt><dd>{{ row.fact.observation }}</dd></template>
          <template v-else-if="row.localTrial"><dt>实测</dt><dd>{{row.localTrial.detail}}</dd></template>
        </dl>
        <TrialDetails v-if="row.localTrial" :trial="row.localTrial" :clause="row.clause">
          <p v-if="row.localTrial.previous">上次问题　{{row.localTrial.previous}}</p>
          <p v-for="previous in row.previous" :key="previous.fact">
            <button v-if="previous.original" type="button" class="underline"
              @click="emit('source',reader.specId,row.clause,previous.fact)">查看原记录 · {{localTime(previous.at)}}</button>
          </p>
        </TrialDetails>
        <div v-if="row.experience && !row.issue" class="experience">
          <p v-if="!row.reviewedAt">采信只覆盖实测，仍需{{ row.experience.role }}体验。</p>
          <template v-else>
            <p v-for="note in row.experience.notes" :key="note.at"><time :datetime="note.at">{{ localTime(note.at) }}</time> · {{ note.observation }}</p>
            <details :open="!row.experience.notes?.length">
              <summary>{{ row.experience.notes?.length ? '补充' : '记录' }}{{ row.experience.role }}体验</summary>
              <p class="muted">仅记录本人实际体验或收到的原话，保留历史，不作签收。</p>
              <Textarea v-model="drafts[row.clause]" :aria-label="row.clause+' 体验反馈'" :disabled="busy"
                :maxlength="1000" placeholder="做了什么，实际感受如何？" />
              <p v-if="drafts[row.clause]?.trim() && drafts[row.clause]?.trim() === row.experience.notes?.at(-1)?.observation"
                class="muted" role="status">这条反馈已记录。</p>
              <Button v-else type="button" variant="outline" :disabled="busy || !drafts[row.clause]?.trim()"
                @click="feedback(row.revision,row.clause)">保存反馈</Button>
            </details>
          </template>
        </div>
        <div v-if="row.points?.length" class="points">
          <b>逐项对照</b>
          <dl v-for="point in row.points" :key="point.expected" class="comparison">
            <dt>预期</dt><dd>{{ point.expected }}</dd>
            <dt>{{ row.issue ? '原记录' : '实测' }}</dt><dd>{{ point.observed }}</dd>
          </dl>
        </div>

        <div v-if="row.needsRetest && !row.issue && !row.reviewedAt" class="acb-line">
          <Button variant="outline" :disabled="busy || !!chosen.length" :aria-label="'采信 '+row.clause+' 实测'"
            @click="decide('use',row.revision,[row.clause])">核实后采信本条</Button>
        </div>
        <details v-if="row.fact" class="trace">
          <summary>
            <span>操作与依据</span>
            <span v-if="row.verified?.cases">{{ row.verified.cases }} 个本地用例通过</span>
            <span v-if="row.verified?.readings">{{ row.verified.readings }} 项读回相符</span>
            <span v-if="row.previous.length" class="prior-count"><History aria-hidden="true" />{{ row.previous.length }} 条反例</span>
            <span class="byline">{{ row.fact.actor }}<time :datetime="row.at">{{ localTime(row.at) }}</time></span>
          </summary>
          <div class="material">
            <div>
              <div class="record-link">
                <b>实测操作</b>
                <button type="button" @click="emit('source',reader.specId,row.clause,row.fact.id)">
                  在 Playbook 查看原记录<ArrowUpRight aria-hidden="true" />
                </button>
              </div>
              <p v-if="row.fact.action">{{ row.fact.action }}</p>
            </div>
            <template v-if="compact">
              <div><b>实测环境</b><p>{{ op.environment }}</p></div>
              <div><b>来源与受测文件</b><p>{{ group.source }}</p></div>
              <EvidenceDigest v-if="reader.version" label="当前规格版本" :value="reader.version" />
              <EvidenceDigest v-for="revision in op.revisions" :key="revision.entry" :label="revision.entry" :value="revision.head" />
              <EvidenceDigest v-for="file in group.files" :key="file.path" file :label="file.path" :value="file.sha256" />
              <div class="file-list">
                <b>本次操作原件</b>
                <EvidenceDigest v-for="file in op.artifacts" :key="file.path" file :label="file.path" :value="file.sha256" />
              </div>
            </template>
            <div v-if="row.fact.limits"><b>验证范围</b><p>{{ row.fact.limits }}</p></div>
            <div v-if="!row.issue && !row.reviewedAt && !row.needsRetest">
              <Button variant="outline" :aria-label="'将 '+row.clause+' 列为待补验'" :disabled="busy || !!chosen.length"
                @click="decide('recheck',row.revision,[row.clause])">列为待补验</Button>
              <small>仅标记本条，暂不派发任务。</small>
            </div>
            <div v-if="row.references?.length">
              <b>引用范围（含上级和共同规则）</b>
              <p v-for="ref in row.references" :key="ref.source + '#' + ref.title">{{ ref.title }} · {{ ref.source }}</p>
            </div>
            <EvidenceDigest v-if="!row.issue && !op.shared && row.verified?.contract" :label="contractLabel(row)" :value="row.verified.contract" />
            <EvidenceDigest v-if="row.commits" label="原核对提交" :value="row.commits.original" />
            <div v-if="row.files?.length" class="file-list">
              <b>本条受测文件</b>
              <EvidenceDigest v-for="file in row.files" :key="file.path" file :label="file.path" :value="file.sha256" />
            </div>
            <div v-if="row.artifacts?.length" class="file-list">
              <b>本条原件</b>
              <EvidenceDigest v-for="file in row.artifacts" :key="file.path" file :label="file.path" :value="file.sha256" />
            </div>
            <div v-for="prior in row.previous" :key="prior.fact" class="prior">
              <button type="button" @click="emit('source',reader.specId,row.clause,prior.fact)">
                原反例 · {{ localTime(prior.at) }}<ArrowUpRight aria-hidden="true" />
              </button>
              <p>{{ prior.original?.observation }}</p>
            </div>
            <EvidenceDigest v-if="row.reusedFrom" label="原规格版本" :value="row.reusedFrom.version" />
            <EvidenceDigest label="记录编号与摘要" :value="row.digest" :record="row.record" />
          </div>
        </details>
      </article>
    </section>
    </template>
    <div v-if="hasBatch" class="review-actions">
      <span v-if="chosen.length && correcting" role="status">整改 {{ chosen.length }} 条</span>
      <span v-else-if="chosen.length" role="status">本版 {{ chosen.length - reused }} 条 · 沿用 {{ reused }} 条</span>
      <span v-else role="status">已采信 {{ accepted }}/{{ all.length }} 条 · 可勾选同组实测</span>
      <template v-if="hasBatch">
        <Button v-if="suggested.length > 1" variant="outline" :disabled="busy"
          @click="toggleSuggested">{{ full ? '取消批选' : (correcting ? '选择同批整改 ' : '选择可合并的 ') + suggested.length + ' 条' }}</Button>
        <Button v-if="chosen.length" :disabled="busy" @click="accept">采信所选 {{ chosen.length }} 条</Button>
      </template>
    </div>
  </div>
</template>

<style scoped src="./project-evidence.css"></style>
