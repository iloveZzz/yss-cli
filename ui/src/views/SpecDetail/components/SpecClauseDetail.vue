<script setup lang="ts">
import { computed } from 'vue'
import ClauseEvidence from './ClauseEvidence.vue'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { ArrowUpRight, ChevronRight, ExternalLink, LocateFixed } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AC_BUCKET_META,
  DRIFT_LABELS,
  FR_SUMMARY_META,
  OQ_STATE_LABELS,
  type ProjectedAcClause,
  type ProjectedFrClause,
} from '@/services/workbench-clauses'

const props = withDefaults(defineProps<{
  mode: 'fr' | 'ac'
  fr?: ProjectedFrClause
  ac?: ProjectedAcClause
  acMapById: Map<string, ProjectedAcClause>
  frMapById: Map<string, ProjectedFrClause>
  pureTeamNoDisk: boolean
  inline?: boolean
  hits?: string[]
  expanded?: string
  showAll?: boolean
  noSource?: boolean
}>(), {
  inline: false,
  hits: () => [],
  expanded: '',
})

const emit = defineEmits<{
  expand: [id: string]
  toggleAll: []
  locateSource: [clauseId: string, sectionHeading: string]
  jumpClause: [targetView: 'fr' | 'ac', id: string]
  openQuestion: [questionId: string]
  openEvidence: [ac: ProjectedAcClause]
}>()

const visibleIds = computed(() => props.hits.length && !props.showAll ? props.hits : props.fr?.acRefs ?? [])
const record = computed(() => props.acMapById.get(props.expanded))

function frRatioText(fr: ProjectedFrClause): string {
  if (!fr.covered || fr.authoritySource === 'none' || fr.authoritySource === 'teamOfflineUnverified') return ''
  if (fr.applicableCount === 0) return ''
  return `${fr.passedCount}/${fr.applicableCount}`
}

function frZeroDetail(fr: ProjectedFrClause): string {
  if (fr.summaryState === 'zeroApplicable') {
    const parts: string[] = []
    if (fr.excludedCount > 0) parts.push(`排除 ${fr.excludedCount}`)
    if (fr.optionalCount > 0) parts.push(`可选 ${fr.optionalCount}`)
    return parts.join('、')
  }
  return ''
}

function evidenceActionLabel(ac: ProjectedAcClause): string {
  if (!ac.targetLink) return ''
  if (ac.targetLink.kind === 'team') return '定位本轮'
  if (ac.targetLink.kind === 'bot') return '查看 Bot 证据'
  return '查看归档证据'
}
</script>

<template>
  <article
    v-if="props.mode === 'fr' && props.fr"
    class="clause-detail"
    :class="{ 'is-inline': props.inline }"
    :aria-label="`${props.fr.id} 详情`"
  >
    <header class="detail-header">
      <div class="detail-meta-row">
        <span class="detail-id tabular-nums">{{ props.fr.id }}</span>
        <Badge v-if="!props.noSource || props.fr.summaryState !== 'noEvidenceSource'" variant="outline" :class="`tone-${FR_SUMMARY_META[props.fr.summaryState].tone}`">
          <span aria-hidden="true">{{ FR_SUMMARY_META[props.fr.summaryState].symbol }}</span>
          {{ FR_SUMMARY_META[props.fr.summaryState].label }}
          <template v-if="frRatioText(props.fr)">（{{ frRatioText(props.fr) }}）</template>
          <template v-else-if="frZeroDetail(props.fr)">（{{ frZeroDetail(props.fr) }}）</template>
        </Badge>
        <Badge v-if="props.fr.unadoptedAddedCount > 0" variant="outline" class="tone-warning">
          另含 {{ props.fr.unadoptedAddedCount }} 条正文新增未纳入
        </Badge>
      </div>
      <h3 v-if="!props.inline" class="detail-heading">
        <MarkdownReading mode="summary" :source="props.fr.title === props.fr.id ? props.fr.id : props.fr.title" />
      </h3>
      <div class="detail-location-bar">
        <span class="muted">
          所在章节 · 第 {{ props.fr.line }} 行（{{ props.fr.sectionHeading || '正文' }}）
        </span>
        <div class="detail-actions">
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="detail-action-btn"
            @click="emit('locateSource', props.fr.id, props.fr.sectionHeading)"
          >
            <LocateFixed :size="14" aria-hidden="true" />
            定位正文
          </Button>
        </div>
      </div>
    </header>

    <section class="detail-section">
      <h4 class="detail-section-title">规则正文</h4>
      <MarkdownReading class="detail-body" :source="props.fr.summary || props.fr.title" />
      <p v-if="props.fr.subClauseRefs.length > 0" class="muted detail-sub-meta">
        文中子条款引用：{{ props.fr.subClauseRefs.join('、') }}
      </p>
    </section>

    <section class="detail-section">
      <div class="detail-section-head">
        <h4 class="detail-section-title">关联的 AC 明细</h4>
        <span class="muted tabular-nums detail-section-count">
          <template v-if="props.hits.length">命中 {{ props.hits.length }} / </template>{{ props.fr.acRefs.length }} 条
          <Button v-if="props.hits.length && props.hits.length < props.fr.acRefs.length" variant="link" size="xs" @click="emit('toggleAll')">
            {{ props.showAll ? '仅看命中' : '显示全部' }}
          </Button>
        </span>
      </div>
      <ul v-if="props.fr.acRefs.length > 0" class="linked-clause-list">
        <li v-for="acId in visibleIds" :key="acId">
          <button
            type="button"
            class="linked-clause-item"
            :aria-expanded="props.expanded === acId"
            @click="emit('expand', props.expanded === acId ? '' : acId)"
          >
            <div class="linked-clause-main">
              <span class="linked-id tabular-nums">{{ acId }}</span>
              <span v-if="props.acMapById.get(acId)?.title && props.acMapById.get(acId)!.title !== acId" class="linked-title">
                <MarkdownReading mode="summary" :source="props.acMapById.get(acId)!.title" />
              </span>
              <span
                v-if="(props.acMapById.get(acId)?.frRefs.length ?? 0) > 1"
                class="muted linked-shared"
              >
                共享覆盖：{{ props.acMapById.get(acId)!.frRefs.join('、') }}
              </span>
            </div>
            <div class="linked-clause-side">
              <Badge v-if="props.acMapById.get(acId)?.required === false && !props.acMapById.get(acId)?.excluded" variant="secondary">可选</Badge>
              <Badge
                v-if="props.acMapById.has(acId) && !(props.noSource && props.acMapById.get(acId)?.bucket === 'noEvidenceSource')"
                variant="outline"
                :class="`tone-${AC_BUCKET_META[props.acMapById.get(acId)!.bucket].tone}`"
              >
                <span aria-hidden="true">{{ AC_BUCKET_META[props.acMapById.get(acId)!.bucket].symbol }}</span>
                {{ AC_BUCKET_META[props.acMapById.get(acId)!.bucket].shortLabel }}
              </Badge>
              <ChevronRight :size="14" class="linked-arrow" aria-hidden="true" />
            </div>
          </button>
          <div v-if="props.expanded === acId && record" class="ac-record">
            <MarkdownReading :source="record.summary || record.title" />
            <ClauseEvidence :ac="record" />
            <div class="detail-actions">
              <Button type="button" variant="outline" size="xs" @click="emit('jumpClause', 'ac', acId)">查看完整验收</Button>
              <Button v-if="record.targetLink" type="button" variant="outline" size="xs" @click="emit('openEvidence', record)">
                {{ evidenceActionLabel(record) }}
              </Button>
            </div>
          </div>
        </li>
      </ul>
      <div v-else class="detail-empty-callout tone-danger">
        ! 当前尚无任何 AC 覆盖此规则
      </div>
    </section>

    <section v-if="props.fr.pendingOqs.length > 0" class="detail-section">
      <div class="detail-section-head">
        <h4 class="detail-section-title">受影响的待处理 OQ</h4>
        <span class="muted tabular-nums detail-section-count">{{ props.fr.pendingOqs.length }} 项</span>
      </div>
      <ul class="oq-detail-list">
        <li v-for="oq in props.fr.pendingOqs" :key="oq.questionId">
          <button
            type="button"
            class="oq-detail-item"
            @click="emit('openQuestion', oq.questionId)"
          >
            <div class="oq-detail-main">
              <span class="oq-detail-id tabular-nums">{{ oq.questionId }}</span>
              <span class="oq-detail-title"><MarkdownReading mode="summary" :source="oq.title" /></span>
              <span v-if="oq.via === 'ac'" class="muted oq-via">经关联 AC 影响</span>
            </div>
            <div class="oq-detail-side">
              <Badge variant="outline" class="tone-warning">
                {{ OQ_STATE_LABELS[oq.state] }}
              </Badge>
              <ArrowUpRight :size="14" class="linked-arrow" aria-hidden="true" />
            </div>
          </button>
        </li>
      </ul>
    </section>
  </article>

  <article
    v-else-if="props.mode === 'ac' && props.ac"
    class="clause-detail"
    :class="{ 'is-inline': props.inline }"
    :aria-label="`${props.ac.id} 详情`"
  >
    <header class="detail-header">
      <div class="detail-meta-row">
        <span class="detail-id tabular-nums">{{ props.ac.id }}</span>
        <Badge v-if="!props.noSource || props.ac.bucket !== 'noEvidenceSource'" variant="outline" :class="`tone-${AC_BUCKET_META[props.ac.bucket].tone}`">
          <span aria-hidden="true">{{ AC_BUCKET_META[props.ac.bucket].symbol }}</span>
          {{ AC_BUCKET_META[props.ac.bucket].label }}
        </Badge>
        <Badge v-if="!props.ac.required && !props.ac.excluded" variant="secondary">
          可选验收
        </Badge>
        <Badge v-if="props.ac.driftState !== 'none'" variant="outline" class="tone-warning">
          {{ DRIFT_LABELS[props.ac.driftState] }}
        </Badge>
      </div>
      <h3 v-if="!props.inline" class="detail-heading">
        <MarkdownReading mode="summary" :source="props.ac.title === props.ac.id ? props.ac.id : props.ac.title" />
      </h3>
      <div class="detail-location-bar">
        <span class="muted">
          <template v-if="props.ac.line">第 {{ props.ac.line }} 行（{{ props.ac.sectionHeading || '验收' }}）</template>
          <template v-else>{{ props.ac.sectionHeading || '本轮采用验收条款' }}</template>
          <template v-if="props.ac.sourceKind === 'heading' || props.ac.sourceKind === 'list' || props.ac.sourceKind === 'boldParagraph'"> · 非表格兼容定义</template>
        </span>
        <div class="detail-actions">
          <Button
            v-if="!props.pureTeamNoDisk && props.ac.line"
            type="button"
            variant="outline"
            size="sm"
            class="detail-action-btn"
            @click="emit('locateSource', props.ac.id, props.ac.sectionHeading)"
          >
            <LocateFixed :size="14" aria-hidden="true" />
            定位正文
          </Button>
          <Button
            v-if="props.ac.targetLink"
            type="button"
            variant="outline"
            size="sm"
            class="detail-action-btn"
            @click="emit('openEvidence', props.ac)"
          >
            <ExternalLink :size="13" aria-hidden="true" />
            {{ evidenceActionLabel(props.ac) }}
          </Button>
        </div>
      </div>
    </header>

    <section class="detail-section">
      <h4 class="detail-section-title">验收条件</h4>
      <div
        v-if="props.ac.adoptedSummary && (props.ac.driftState === 'textChanged' || props.ac.driftState === 'wholeSpecDrifted')"
        class="clause-diff-compare"
      >
        <div class="clause-diff-block clause-diff-current">
          <div class="clause-diff-tag">当前磁盘正文</div>
          <p class="detail-body">{{ props.ac.summary }}</p>
        </div>
        <div class="clause-diff-block clause-diff-adopted">
          <div class="clause-diff-tag">采用版旧文</div>
          <p class="detail-body muted">{{ props.ac.adoptedSummary }}</p>
        </div>
      </div>
      <MarkdownReading v-else class="detail-body" :source="props.ac.summary || props.ac.title" />
      <p v-if="props.ac.historicalPassedNote" class="detail-warning-note">
        {{ props.ac.historicalPassedNote }}
      </p>
    </section>

    <section v-if="!props.pureTeamNoDisk" class="detail-section">
      <div class="detail-section-head">
        <h4 class="detail-section-title">关联规则 FR</h4>
        <span v-if="props.ac.frRefs.length > 0" class="muted tabular-nums detail-section-count">
          {{ props.ac.frRefs.length }} 条
        </span>
      </div>
      <ul v-if="props.ac.frRefs.length > 0" class="linked-clause-list">
        <li v-for="frId in props.ac.frRefs" :key="frId">
          <button
            type="button"
            class="linked-clause-item"
            @click="emit('jumpClause', 'fr', frId)"
          >
            <div class="linked-clause-main">
              <span class="linked-id tabular-nums">{{ frId }}</span>
              <span v-if="props.frMapById.get(frId)?.title && props.frMapById.get(frId)!.title !== frId" class="linked-title">
                <MarkdownReading mode="summary" :source="props.frMapById.get(frId)!.title" />
              </span>
            </div>
            <div class="linked-clause-side">
              <Badge
                v-if="props.frMapById.has(frId) && !(props.noSource && props.frMapById.get(frId)?.summaryState === 'noEvidenceSource')"
                variant="outline"
                :class="`tone-${FR_SUMMARY_META[props.frMapById.get(frId)!.summaryState].tone}`"
              >
                {{ FR_SUMMARY_META[props.frMapById.get(frId)!.summaryState].label }}
              </Badge>
              <ChevronRight :size="14" class="linked-arrow" aria-hidden="true" />
            </div>
          </button>
        </li>
      </ul>
      <p v-else-if="props.ac.undefinedFrRefs.length > 0" class="detail-warning-note">
        引用未在本篇定义的规则：{{ props.ac.undefinedFrRefs.join('、') }}
      </p>
      <p v-else class="muted detail-sub-meta">未关联特定 FR</p>
    </section>

    <section v-if="props.ac.pendingOqs.length > 0" class="detail-section">
      <div class="detail-section-head">
        <h4 class="detail-section-title">受影响的待处理 OQ</h4>
        <span class="muted tabular-nums detail-section-count">{{ props.ac.pendingOqs.length }} 项</span>
      </div>
      <ul class="oq-detail-list">
        <li v-for="oq in props.ac.pendingOqs" :key="oq.questionId">
          <button
            type="button"
            class="oq-detail-item"
            @click="emit('openQuestion', oq.questionId)"
          >
            <div class="oq-detail-main">
              <span class="oq-detail-id tabular-nums">{{ oq.questionId }}</span>
              <span class="oq-detail-title"><MarkdownReading mode="summary" :source="oq.title" /></span>
            </div>
            <div class="oq-detail-side">
              <Badge variant="outline" class="tone-warning">
                {{ OQ_STATE_LABELS[oq.state] }}
              </Badge>
              <ArrowUpRight :size="14" class="linked-arrow" aria-hidden="true" />
            </div>
          </button>
        </li>
      </ul>
    </section>

    <section class="detail-section">
      <h4 class="detail-section-title">实测证据与签收</h4>
      <ClauseEvidence :ac="props.ac" />
    </section>
  </article>
</template>

<style scoped>
.clause-detail {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 20px 24px 28px;
  min-inline-size: 0;
}
.clause-detail.is-inline {
  gap: 14px;
  padding: 14px 16px 16px;
  background: var(--brand-color-bg-layout);
  border-top: 1px solid var(--yss-colors-border);
}
.detail-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.is-inline .detail-header {
  gap: 6px;
  padding-bottom: 10px;
}
.detail-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}
.detail-id {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--brand-color-bg-layout);
  border: 1px solid var(--yss-colors-border);
  font-size: 12px;
  font-weight: 650;
  color: var(--brand-color-text-heading);
}
.is-inline .detail-id {
  background: var(--brand-color-bg-container);
}
.detail-heading {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  line-height: 1.45;
  color: var(--brand-color-text-heading);
  overflow-wrap: anywhere;
}
.detail-location-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  font-size: 12px;
}
.detail-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.detail-action-btn {
  height: 28px;
  min-height: 28px;
  padding: 0 10px;
  font-size: 12px;
  gap: 5px;
}
.detail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-inline-size: 0;
}
.detail-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.detail-section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
}
.detail-section-count {
  font-size: 11.5px;
}
.detail-body {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--brand-color-text);
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.detail-sub-meta {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
}
.detail-warning-note {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, #c27803 35%, var(--yss-colors-border));
  background: color-mix(in srgb, #c27803 6%, transparent);
  color: #8f5600;
  font-size: 12.5px;
  line-height: 1.55;
}
.detail-empty-callout {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px dashed var(--yss-colors-border);
  font-size: 12.5px;
}
.linked-clause-list,
.oq-detail-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.linked-clause-item,
.oq-detail-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  inline-size: 100%;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
  color: inherit;
  text-align: start;
  cursor: pointer;
}
.linked-clause-item[aria-expanded="true"] .linked-arrow { transform: rotate(90deg); }
.linked-clause-item[aria-expanded="true"],
.linked-clause-item:hover,
.oq-detail-item:hover {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
}
.linked-clause-item:focus-visible,
.oq-detail-item:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 2px;
}
.linked-clause-main,
.oq-detail-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  min-inline-size: 0;
  flex: 1 1 auto;
}
.linked-id,
.oq-detail-id {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.linked-id {
  color: var(--yss-color-primary-control);
}
.oq-detail-id {
  color: #8f5600;
}
.linked-title,
.oq-detail-title {
  font-size: 13px;
  line-height: 1.45;
  color: var(--brand-color-text-heading);
  overflow-wrap: anywhere;
}
.linked-shared,
.oq-via {
  font-size: 11.5px;
}
.linked-clause-side,
.oq-detail-side {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.linked-arrow {
  color: var(--brand-color-text-secondary);
  flex: none;
}
.ac-record {
  padding: 10px 12px;
  background: var(--brand-color-bg-layout);
  border-radius: 8px;
  overflow-wrap: anywhere;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.clause-diff-compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.clause-diff-block {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-layout);
}
.clause-diff-current {
  border-color: color-mix(in srgb, #c27803 40%, var(--yss-colors-border));
}
.clause-diff-tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
  margin-block-end: 4px;
}
.tone-danger {
  border-color: color-mix(in srgb, #bd3037 45%, var(--yss-colors-border));
  color: #a6262c;
}
.tone-warning {
  border-color: color-mix(in srgb, #c27803 45%, var(--yss-colors-border));
  color: #8f5600;
}
.tone-info {
  border-color: color-mix(in srgb, #3e6ae1 45%, var(--yss-colors-border));
  color: #2952be;
}
.tone-success {
  border-color: color-mix(in srgb, #1c7d48 45%, var(--yss-colors-border));
  color: #16663a;
}
.tone-muted {
  color: var(--brand-color-text-secondary);
}
@media (max-width: 780px) {
  .clause-diff-compare {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .linked-clause-item,
  .oq-detail-item {
    transition: border-color var(--workbench-motion-fast), background-color var(--workbench-motion-fast);
  }
}
</style>
