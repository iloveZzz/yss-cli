<script setup lang="ts">
import { useId } from 'vue'
import { evidenceBasisLabels, type EvidenceBasisInput } from '@/services/workbench-delivery'

defineProps<{ requireContent: boolean }>()
const basis = defineModel<EvidenceBasisInput>({ required: true })
const id = useId()
</script>

<template>
  <fieldset>
    <legend>可回查的依据</legend>
    <div class="delivery-modes">
      <label v-for="(label, kind) in evidenceBasisLabels" :key="kind">
        <input v-model="basis.kind" type="radio" :name="id + '-kind'" :value="kind" />
        {{ label }}
      </label>
    </div>
    <label v-if="basis.kind === 'ciResult'">
      CI 作业编号或链接
      <input v-model="basis.reference" name="ciReference" :required="requireContent || !!basis.text.trim()"
        maxlength="2048" autocapitalize="none" autocorrect="off" spellcheck="false" />
    </label>
    <label>
      {{ evidenceBasisLabels[basis.kind] }}
      <textarea v-model="basis.text" name="basisText" :required="requireContent" :aria-describedby="id + '-help'"
        rows="5" maxlength="98304" />
    </label>
    <p :id="id + '-help'" class="muted">最多 96 KiB，可粘贴已有输出、结果或人工检查记录。</p>
  </fieldset>
</template>
