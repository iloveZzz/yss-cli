<script setup lang="ts">
import { onMounted } from 'vue'
import { Button as B } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { prefs, mod, storageError } from './model'
defineEmits<{ back: [] }>()
const inactive = ['workbench', 'projects', 'specs', 'wiki', 'changes', 'issues'] as const
const groups = [
  '本机与诊断',
  '外观',
  '输入与发送',
  'Pi 与扩展',
  '桌面控制',
  '移动设备',
  '备份与恢复',
  '存储维护',
  '工程维护',
  '研发关联',
]
onMounted(() =>
  document
    .querySelector<HTMLElement>('.settings-navigation [data-state="active"]')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
)
</script>
<template>
  <aside id="workbench-rail" class="workbench-rail scroll-fade-y" data-collapsed="true">
    <nav class="rail-nav">
      <span v-for="icon in inactive" :key="icon" class="rail-link"><WorkbenchRailIcon :name="icon" /></span>
      <B variant="ghost" class="rail-link" aria-label="Bot 工作区" title="Bot 工作区" @click="$emit('back')">
        <WorkbenchRailIcon name="bot" />
      </B>
    </nav>
    <div class="rail-actions">
      <span class="rail-link" aria-current="page" title="本机设置"
        ><WorkbenchRailIcon name="settings"
      /></span>
      <span class="rail-divider" data-slot="separator" />
      <span class="rail-link"><WorkbenchRailIcon name="profile" /></span>
    </div>
  </aside>
  <main class="main settings">
    <div class="workbench-view">
      <div class="page-heading">
        <Breadcrumb class="min-w-0"
          ><BreadcrumbList class="breadcrumb-list">
            <BreadcrumbItem>工作台</BreadcrumbItem>
            <BreadcrumbSeparator class="breadcrumb-separator"
              ><span class="breadcrumb-slash"
            /></BreadcrumbSeparator>
            <BreadcrumbItem
              ><h1 class="breadcrumb-heading">
                <BreadcrumbPage class="breadcrumb-current">本机设置</BreadcrumbPage>
              </h1></BreadcrumbItem
            >
          </BreadcrumbList></Breadcrumb
        >
        <B variant="outline" @click="$emit('back')">返回对话</B>
      </div>
      <Tabs model-value="输入与发送" activation-mode="manual">
        <TabsList v-scroll-edges class="settings-navigation scroll-fade-x" aria-label="设置分组">
          <TabsTrigger v-for="item in groups" :key="item" :value="item" :disabled="item !== '输入与发送'">{{
            item
          }}</TabsTrigger>
        </TabsList>
        <TabsContent value="输入与发送" class="min-w-0">
          <Card class="platform-section block gap-0 py-0 shadow-none">
            <div class="section-heading">
              <h2>Bot 输入框</h2>
              <B variant="outline" @click="prefs.append = true; prefs.modifier = false">恢复默认</B>
            </div>
            <div class="fields">
              <section>
                <div>
                  <h3>运行中发送消息</h3>
                  <p>排队的消息等本轮结束后由你确认发送。立即追加可把补充发给当前助手。</p>
                </div>
                <div class="seg segmented" role="group" aria-label="运行中发送消息">
                  <B variant="ghost" :aria-pressed="!prefs.append" @click="prefs.append = false">排队发送</B>
                  <B variant="ghost" :aria-pressed="prefs.append" @click="prefs.append = true">立即追加</B>
                </div>
              </section>
              <section>
                <div>
                  <h3>发送快捷键</h3>
                  <p>{{ prefs.modifier ? 'Enter 或 Shift + Enter 换行。' : 'Shift + Enter 换行。' }}</p>
                </div>
                <div class="seg segmented" role="group" aria-label="发送快捷键">
                  <B variant="ghost" :aria-pressed="!prefs.modifier" @click="prefs.modifier = false">Enter</B>
                  <B variant="ghost" :aria-pressed="prefs.modifier" @click="prefs.modifier = true"
                    >{{ mod }} + Enter</B
                  >
                </div>
              </section>
            </div>
            <div class="pref-foot">
              <p v-if="storageError" role="alert">偏好未保存到本机，请检查浏览器存储空间。</p>
              <p v-else>适用于本机的单聊和频道。更改立即生效，已排队的消息保持原样。</p>
              <p>执行者唯一时，未点名的普通文字默认追加。可从发送按钮旁的菜单单次改选。待审批时请在原卡处理。</p>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  </main>
</template>
