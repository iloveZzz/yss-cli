<script setup lang="ts">
import { computed, ref } from 'vue'
import { ScanSearch, UserRound } from '@lucide/vue'
import { Button } from '@/components/ui/button'
const props=defineProps<{preview?:boolean}>()
const role=ref('普通员工')
const another=ref(false)
const selected=ref('')
const rows=computed(()=>another.value ? [] : role.value==='普通员工'?['示例联系人甲']:['示例联系人甲','示例联系人乙'])
function changeRole(value:string){
  role.value=value
  selected.value=''
}
</script>
<template>
  <div class="demo-contacts" :class="{'sample-application':props.preview}">
    <div class="roles" role="group" aria-label="选择模拟角色">
      <span v-if="preview">以谁的身份查看</span>
      <Button v-for="name in ['普通员工','主管']" :key="name" size="sm" :variant="role===name?'default':'outline'"
              :aria-pressed="role===name" @click="changeRole(name)">{{name}}</Button>
    </div>
    <template v-if="preview">
      <h2>新增联系人</h2>
      <div class="phone-example">
        <div><small>手机号码</small><b>{{another?'138 **** 0002':'138 **** 0001'}}</b></div>
        <Button variant="outline" size="sm" @click="another=!another;selected=''">{{another?'换回原号码':'换一个号码'}}</Button>
      </div>
    </template>
    <div aria-live="polite" aria-atomic="true">
      <p v-if="preview" class="match-heading"><ScanSearch/>{{rows.length?'疑似重复联系人 · '+rows.length+' 人':'当前范围内未找到重复联系人'}}</p>
      <p v-else>同一号码 · 发现 {{rows.length}} 人</p>
      <ul>
        <li v-for="name in rows" :key="name">
          <UserRound/>{{name}}
          <Button v-if="preview" size="sm" variant="link" :aria-expanded="selected===name"
                  @click="selected=selected===name?'':name">{{selected===name?'收起':'核对归属'}}</Button>
          <small v-if="selected===name">归属 · {{name.endsWith('甲')?'第一组':'第二组'}}</small>
        </li>
      </ul>
    </div>
  </div>
</template>
