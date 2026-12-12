<script setup lang="ts">
import { computed,ref } from 'vue'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import Pick from './Pick.vue'
import type {Answer} from './logic'
const props=defineProps<{a:Answer}>()
const region=ref('sh'),street=ref('')
const dob=ref('2000-12-13'),age=ref('26'),login=ref('手机')
const check=computed(()=>{
  const a=props.a
  if(!a.age)return '先在 Q4 选择年龄录入方式。'
  if(a.age==='both'&&!a.priority)return '需要先决定显示依据。'
  if(a.age!=='manual'&&dob.value>'2026-12-12')return '出生日期不能晚于基准日。'
  if(a.age!=='manual'&&a.need==='yes'&&!dob.value)return '请填写出生日期。'
  if(a.age!=='birth'&&(a.age==='both'?a.extra:a.need)==='yes'&&age.value==='')return '请填写年龄。'
  if(a.age!=='birth'&&age.value!==''&&!/^\d+$/.test(String(age.value)))return '请填写非负整数。'
  const y=dob.value?String(2026-Number(dob.value.slice(0,4))-Number(dob.value.slice(5)>'12-12')):''
  const actual=a.age==='birth'?y:a.age==='manual'?age.value:a.priority==='birth'?y||age.value:age.value||y
  return actual===''?'未填写年龄':'显示 '+actual+' 岁'+(a.age==='birth'?' · 只读':'')
})
</script>
<template>
  <div class="trial">
    <div class="between"><b>个人资料 · 规则试验</b><small>模拟输入</small></div>
    <p>以 2026 年 12 月 12 日为例</p>
    <template v-if="a.age">
      <template v-if="a.age!=='manual'">
        <Label for="birth">出生日期</Label><Input type="date" id="birth" v-model="dob"/>
        <div class="row"><Button size="sm" variant="outline" @click="dob='2000-12-12'">今天生日</Button><Button size="sm" variant="outline" @click="dob='2000-12-13'">明天生日</Button><Button size="sm" variant="ghost" @click="dob=''">留空</Button></div>
      </template>
      <template v-if="a.age!=='birth'"><Label for="age">手填年龄</Label><Input id="age" inputmode="numeric" v-model="age"/></template>
    </template>
    <strong class="outcome" aria-live="polite">{{check}}</strong>
    <template v-if="a.contact==='dynamic'"><Label>登录方式</Label><Pick v-model="login" label="登录方式" :options="{手机:'手机',邮箱:'邮箱'}"/></template><Label v-else>首次保存的联系方式</Label>
    <p>{{!a.contact?'登录信息规则待决定':a.contact==='dynamic'?(login==='手机'?'手机号':'邮箱')+'必填':a.contact==='mobile'?'手机号必填，邮箱选填':'手机号和邮箱均必填'}}</p>
    <template v-if="a.place">
      <Label for="street">{{a.place==='areas'?'省市区和详细地址':'完整地址'}}</Label>
      <Pick v-if="a.place==='areas'" v-model="region" label="省市区" :options="{sh:'上海市 / 上海市 / 黄浦区',bj:'北京市 / 北京市 / 东城区'}"/>
      <Input id="street" v-model="street" :placeholder="a.place==='areas'?'输入详细地址':'输入完整地址'"/>
    </template>
    <p v-if="a.age==='both'">同时有值时按 Q4.1 显示。仅填写一个允许的值时使用该值。</p>
    <p>试填只影响这里的示例，不改变已选答案。</p>
  </div>
</template>
