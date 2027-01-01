<script setup lang="ts">
import { Check } from '@lucide/vue'

defineProps<{
  title: string
  labels: string[]
  current: number
  shortLabels?: string[]
  interactive?: boolean
  disabled?: boolean
}>()
defineEmits<{ select: [step: number] }>()
</script>
<template>
  <div class="step-path" :class="{ adaptive:shortLabels }" :role="interactive ? 'navigation' : 'group'" :aria-label="title">
    <template v-for="(label,i) in labels" :key="i">
      <i v-if="i" aria-hidden="true" :data-reached="current > i || undefined" />
      <component :is="interactive ? 'button' : 'span'" :type="interactive ? 'button' : undefined"
        class="step-label" :disabled="interactive && disabled || undefined"
        :aria-label="interactive ? label : undefined" :aria-current="current === i + 1 ? 'step' : undefined" :data-past="current > i + 1 || undefined"
        @click="interactive && $emit('select', i + 1)">
        <b aria-hidden="true"><Check v-if="current > i + 1"/><template v-else>{{i+1}}</template></b>
        <span class="step-long">{{ label }}</span>
        <span v-if="shortLabels" class="step-short">{{ shortLabels[i] || label }}</span>
      </component>
    </template>
  </div>
</template>
<style scoped>
.step-path {
  --ink:var(--acb-accent,var(--setup-accent,var(--workbench-action)));
  --quiet:var(--acb-muted,var(--setup-ink-muted,var(--muted-foreground)));
  --rule:var(--acb-line,var(--border));
  display:flex;
  align-items:center;
  gap:5px;
  font-size:12px;
  color:var(--quiet);
  max-width:100%;
}
.step-path i {
  flex:1 1 32px;
  min-width:10px;
  max-width:86px;
  height:2px;
  background:var(--rule);
}
.step-path i::after {
  content:'';
  display:block;
  height:100%;
  background:var(--ink);
  transform-origin:left;
  transform:scaleX(0);
}
.step-path i[data-reached]::after { transform:scaleX(1); }
.step-path .step-label {
  display:flex; align-items:center; justify-content:center; gap:5px;
  min-width:0; padding:3px; font:inherit; line-height:1.45; font-weight:500; border-radius:6px;
}
.step-path button.step-label { min-height:32px; }
.step-short { display:none; }
.adaptive { width:max-content; }
.adaptive .step-label { flex:none; }
.adaptive i { flex:1 1 24px; }
@container (width < 418px) {
  .adaptive { width:100%; gap:3px; }
  .adaptive .step-label { flex:1 1 auto; flex-direction:column; gap:3px; text-wrap:balance; }
  .adaptive i { flex:1 3 18px; align-self:flex-start; margin-top:12px; }
  .adaptive .step-short { display:inline; }
  .adaptive .step-long { display:none; }
}
.step-path b {
  flex:none; display:grid; place-items:center; width:18px; height:18px; line-height:1;
  font-size:11px; font-weight:600; border:1px solid var(--rule); border-radius:50%;
}
.step-path b svg { width:13px; height:13px; }
.step-path [data-past] b { color:var(--ink); border-color:var(--ink); }
.step-path [aria-current], .step-path button:enabled:hover { color:var(--ink); }
.step-path [aria-current] b { color:var(--workbench-on-action,white); background:var(--ink); border-color:var(--ink); }
.step-path button:focus-visible { outline:2px solid var(--ink); }
@media (pointer:coarse),(width < 720px) {
  .step-path button.step-label { min-height:44px; }
}
@media (prefers-reduced-motion:no-preference) {
  :root:not([data-reduced]) .step-path i::after { transition:transform 290ms cubic-bezier(.25,.65,.22,1); }
}
@media (forced-colors:active) {
  .step-path [aria-current] b { outline:2px solid Highlight; }
}
</style>
