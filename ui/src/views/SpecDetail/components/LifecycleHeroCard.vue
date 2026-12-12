<script setup lang="ts">
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  PlayCircle,
  Sparkles,
  XCircle,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'

export type HeroTone = 'neutral' | 'info' | 'active' | 'warning' | 'danger' | 'success'

export interface HeroMetaItem {
  label: string
  value: string
  mono?: boolean
}

withDefaults(defineProps<{
  tone?: HeroTone
  badge?: string
  title: string
  description: string
  meta?: HeroMetaItem[]
  ariaLabel?: string
}>(), {
  tone: 'info',
  badge: '',
  meta: () => [],
  ariaLabel: '生命周期当前引导',
})

function iconFor(tone: HeroTone) {
  switch (tone) {
    case 'success':
      return CheckCircle2
    case 'active':
      return PlayCircle
    case 'warning':
      return AlertTriangle
    case 'danger':
      return XCircle
    case 'info':
      return Compass
    default:
      return Sparkles
  }
}
</script>

<template>
  <section
    class="lifecycle-hero"
    :class="`hero-${tone}`"
    data-glass-surface=""
    :aria-label="ariaLabel"
  >
    <div class="hero-main">
      <div class="hero-icon-wrap" aria-hidden="true">
        <component :is="iconFor(tone)" :size="19" />
      </div>
      <div class="hero-copy">
        <div class="hero-title-row">
          <Badge v-if="badge" variant="outline" class="hero-badge">{{ badge }}</Badge>
          <h2 class="hero-title">{{ title }}</h2>
        </div>
        <p class="hero-desc">{{ description }}</p>
        <div v-if="meta.length" class="hero-meta">
          <span v-for="item in meta" :key="item.label + item.value" class="hero-meta-item">
            <span class="hero-meta-label">{{ item.label }}</span>
            <code v-if="item.mono" class="hero-meta-val">{{ item.value }}</code>
            <span v-else class="hero-meta-val">{{ item.value }}</span>
          </span>
        </div>
      </div>
    </div>

    <div class="hero-side">
      <div v-if="$slots.utility" class="hero-utility">
        <slot name="utility" />
      </div>
      <div v-if="$slots.actions" class="hero-actions">
        <slot name="actions" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.lifecycle-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px 18px;
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid var(--yss-colors-border);
  background: var(--workbench-glass-card, #fff);
  min-width: 0;
}

.lifecycle-hero.hero-info {
  border-color: #d6e2ff;
  background: linear-gradient(135deg, #f7faff 0%, #ffffff 55%);
}

.lifecycle-hero.hero-active {
  border-color: #cbd9fc;
  background: linear-gradient(135deg, #f3f7ff 0%, #ffffff 60%);
}

.lifecycle-hero.hero-warning {
  border-color: #f0d7b5;
  background: linear-gradient(135deg, #fffaf2 0%, #ffffff 60%);
}

.lifecycle-hero.hero-danger {
  border-color: #f1c6c9;
  background: linear-gradient(135deg, #fff5f5 0%, #ffffff 60%);
}

.lifecycle-hero.hero-success {
  border-color: #c5e6d9;
  background: linear-gradient(135deg, #f3fbf7 0%, #ffffff 60%);
}

.hero-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  flex: 1 1 360px;
}

.hero-icon-wrap {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: #edf2ff;
  color: #3e6ae1;
}

.hero-warning .hero-icon-wrap {
  background: #fff2df;
  color: #b5650c;
}

.hero-danger .hero-icon-wrap {
  background: #fdebec;
  color: #bd3037;
}

.hero-success .hero-icon-wrap {
  background: #e6f6ef;
  color: #278064;
}

.hero-neutral .hero-icon-wrap {
  background: #eff1f5;
  color: #62666c;
}

.hero-copy {
  min-width: 0;
  display: grid;
  gap: 5px;
}

.hero-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.hero-badge {
  font-size: 11px;
  font-weight: 500;
  background: rgb(255 255 255 / 80%);
}

.hero-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--yss-colors-text-title);
  overflow-wrap: anywhere;
}

.hero-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--brand-color-text-secondary);
  overflow-wrap: anywhere;
}

.hero-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  margin-top: 2px;
}

.hero-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}

.hero-meta-label {
  opacity: 0.85;
}

.hero-meta-val {
  color: var(--brand-color-text);
  font-weight: 500;
}

code.hero-meta-val {
  font-size: 11px;
  padding: 0 4px;
  border-radius: 4px;
  background: #f0f2f6;
}

.hero-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.hero-utility,
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

@media (width < 760px) {
  .hero-side {
    width: 100%;
    align-items: flex-start;
  }
  .hero-utility,
  .hero-actions {
    justify-content: flex-start;
  }
}
</style>
