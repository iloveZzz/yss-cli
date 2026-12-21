<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { inputDefaults, inputPreferences, modifierLabel, preferenceError, preferencesReady,
  retryPreferences, savingPreferences, setPreferences, useComposerPreferences } from '@/services/composer-preferences'

useComposerPreferences()
const rows = computed(() => [
  { key: 'append', label: '运行中发送消息', options: ['排队发送', '立即追加'],
    description: '排队的消息等本轮结束后由你确认发送。立即追加可把补充发给当前助手。' },
  { key: 'modifier', label: '发送快捷键', options: ['Enter', modifierLabel],
    description: inputPreferences.value.modifier ? 'Enter 或 Shift + Enter 换行。' : 'Shift + Enter 换行。' },
] as const)
</script>
<template>
  <Card class="platform-section block gap-0 py-0 shadow-none">
    <div class="section-heading">
      <h2>Bot 输入框</h2>
      <Button variant="outline" :disabled="!preferencesReady" @click="setPreferences(inputDefaults)">恢复默认</Button>
    </div>
    <section v-for="row in rows" :key="row.key" class="preference-row">
      <div><h3 class="font-medium">{{ row.label }}</h3><p>{{ row.description }}</p></div>
      <div class="preference-segments" role="group" :aria-label="row.label">
        <Button v-for="(option, i) in row.options" :key="option" variant="ghost"
          :aria-pressed="inputPreferences[row.key] === Boolean(i)" :disabled="!preferencesReady"
          @click="setPreferences({ [row.key]: Boolean(i) })">{{ option }}</Button>
      </div>
    </section>
    <footer class="border-t pt-3" aria-live="polite">
      <p v-if="preferenceError" role="alert">{{ preferenceError }} <Button variant="outline" size="sm" @click="retryPreferences">重试</Button></p>
      <p v-else-if="savingPreferences">正在保存到本机…</p>
      <p v-else-if="!preferencesReady">正在读取本机设置…</p>
      <p v-else>适用于本机的单聊和频道。更改立即生效，已排队的消息保持原样。</p>
      <p>立即追加只交给当前执行者。可从发送按钮旁的菜单单次改选。待审批时请在原卡处理。</p>
    </footer>
  </Card>
</template>
<style scoped>
.preference-row { display:flex; align-items:center; justify-content:space-between; gap:1.25rem; padding-block:15px; border-top:1px solid var(--color-border) }
p { font-size:12px; line-height:1.65; color:var(--color-muted-foreground) }
h3 + p { margin-top:3px }
.preference-segments { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); width:208px; flex:none; gap:2px; padding:3px; background:color-mix(in srgb,var(--color-foreground) 5%,var(--color-background)); border:1px solid var(--color-border); border-radius:9px }
.preference-segments button { height:25px; min-height:25px; border-radius:6px; color:var(--color-muted-foreground); transform:none; transition:background-color 120ms ease }
.preference-segments button[aria-pressed=true] { background:var(--color-background); color:var(--color-foreground); box-shadow:0 0 0 1px var(--color-border) }
.preference-segments button:active { background-color:var(--color-accent); transform:none; scale:1 }
@media (max-width:650px) { .preference-row { flex-direction:column; align-items:stretch; gap:8px } .preference-segments { width:100% } }
@media (prefers-reduced-motion:reduce) { .preference-segments button { transition:none } }
</style>
