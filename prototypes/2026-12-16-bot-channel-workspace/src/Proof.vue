<script setup lang="ts">
import {CircleCheck, CircleAlert, FileText} from '@lucide/vue'
import {evidence,files,state,phase,accepted} from './model'
</script>
<template>
<div class="proof">
  <div class="row check" v-for="(e,i) in evidence" :key="e">
    <CircleCheck v-if="accepted || (i===2 && state.count)" class="green"/><CircleAlert v-else class="amber"/>
    {{e}}<small class="push">{{accepted || (i===2 && state.count)?'已通过':phase==='blocked'?'暂无法核对':phase==='recheck'?'待复验':'待验证'}}</small>
  </div>
  <div class="file"><strong>pd-spec</strong> · <code>f4561331</code><p>README.md、REPOSITORIES.md</p></div>
  <div class="file" v-for="(f,i) in files" :key="i">
    <div class="row"><FileText/><strong>{{f[1]}}</strong><code class="push">{{f[3]}}</code></div>
    <template v-if="state.written>i">
      <p v-if="phase==='blocked' && i===1" class="red">已写回，验证凭据暂不可读</p>
      <p v-else-if="phase==='reviewing' && i===1">已写回，后端回执已送达，待主持核对</p>
      <p v-else>写回 <code>{{f[2]}}\n</code> · 凭据 <code>{{f[4]}}</code></p>
    </template>
    <p v-else>尚未写回</p>
  </div>
  <p class="muted">版本号为检出基线。写回未提交，仅核对合成文件，未测试真实服务或浏览器。</p>
</div>
</template>
