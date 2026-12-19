<script setup lang="ts">
import { ref, computed } from 'vue'
import { Button } from '@/registry/new-york-v4/ui/button'
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox'
import { Label } from '@/registry/new-york-v4/ui/label'
import { ShieldCheck, Check, LockKeyhole } from '@lucide/vue'
import { workspace } from './workspace'
import { type Work, people } from './catalog'
import Face from './Face.vue'
const props = defineProps<{ t: Work }>()
const { s, close, change, grant } = workspace()
const front = ref(props.t.approved.includes(2)),
  back = ref(props.t.approved.includes(1)),
  test = ref(props.t.approved.includes(3)),
  background = ref(false)
const checks = [
  { i: 2, text: '仅改前端隔离副本', ok: front },
  { i: 1, text: '仅改后端隔离副本', ok: back },
  { i: 3, text: '读取两端候选，独立联调与复验', ok: test },
]
const missing = computed(() => checks.filter((c) => !props.t.approved.includes(c.i)))
const canConfirm = computed(() => missing.value.some((c) => c.ok.value))
function confirm() {
  props.t.approved = checks.filter((c) => c.ok.value).map((c) => c.i)
  grant(props.t, background.value)
}
function pick() {
  front.value = back.value = test.value = true
}

function decline() {
  change(props.t, 'blocked')
  close()
}
</script>
<template>
  <div class="scroll content">
    <div>
      <h3>{{ t.title }} · 第 {{ t.version }} 版</h3>
      <p class="tip">本次 Home 为 hello。Spec 助手已获准只读核对，不重复询问。</p>
    </div>
    <p v-if="t.approved.length" class="tip">
      本次已确认 · {{ t.approved.map((i) => people[i].short).join('、') }}
    </p>
    <div class="section-title">
      需要的许可<Button variant="ghost" class="mini link" @click="pick">勾选必需项</Button>
    </div>
    <div class="roster">
      <Label v-for="c in missing" :key="c.i" :for="'scope' + c.i" class="person">
        <Face :person="c.i" :size="32" /><span
          >{{ people[c.i].name }}<small>{{ people[c.i].repo }} · {{ c.text }}</small></span
        >
        <Checkbox :id="'scope' + c.i" v-model="c.ok.value" />
      </Label>
      <Label class="person" for="bg"
        ><ShieldCheck /><span
          >关闭窗口后继续 <em>可选</em>
          <small>仅限本机服务在线时。本例最多 30 分钟，完成、撤回或到期即结束。</small></span
        >
        <Checkbox id="bg" :disabled="!front || !back || !test" v-model="background" />
      </Label>
    </div>
    <p class="meta"><LockKeyhole />不写回原工程，不提交、不发布。新工作单独核权。</p>
    <p v-if="s.suspended" class="tip">本机服务中断。返回对话并模拟恢复后再授权。</p>
    <p v-else class="tip" aria-live="polite">
      {{
        front && back && test
          ? background
            ? '已选择本次限时后台。'
            : '仅在窗口打开时继续。'
          : '此示例的组合交付需要两端隔离修改和独立验证。'
      }}
    </p>
  </div>
  <footer>
    <Button variant="ghost" @click="decline">暂不授权</Button
    ><Button variant="outline" @click="close">取消</Button
    ><Button :disabled="!canConfirm || s.suspended" @click="confirm"
      ><Check />{{ front && back && test ? '允许本次并开始' : '仅确认所选' }}</Button
    >
  </footer>
</template>
