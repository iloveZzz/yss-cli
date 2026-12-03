<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { CheckCircle2, ChevronDown, ChevronRight, ClipboardList, FileCode2, FolderGit2, Shield, SquareX } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { folderSummary, permissionLimits } from './assistantSettings'
import { models, permissionLabel, statusLabel, type Round } from './model'

const props = defineProps<{ round: Round | undefined; assistantName?: string }>()
const fileOpen = shallowRef(false)
const fileState = computed(() => {
  if (!props.round) return ''
  return { none: '无文件证据', read: '已读取 · 无文件改动', denied: '写入已拒绝 · 无文件改动', outside: '范围外读取已拒绝', written: '已确认写入', unattributed: '观察到文件差异 · 来源待核对' }[props.round.file]
})
const showsDiff = computed(() => props.round?.file === 'written' || props.round?.file === 'unattributed')
const excerpt = computed(() => {
  switch (props.round?.project?.id) {
    case 'crm-backend':
      return ['importBatch(allRows);', 'importBatch(retryableRows);']
    case 'home':
      return ['导入失败时重新上传整个文件。', '保留成功行，修正失败明细后重试。']
    default:
      return ['<DirectoryTree :nodes="departments" />', '<DirectoryTree :nodes="directoryRoot" />']
  }
})
</script>

<template>
  <div v-if="!round" class="detail-empty">
    <ClipboardList :size="24" aria-hidden="true" />
    <p>发送任务后，这里会显示本轮权限、结果与日志。</p>
  </div>
  <div v-else class="round-details">
    <Tabs default-value="result">
      <TabsList class="detail-tabs" aria-label="结论依据">
        <TabsTrigger value="result">结果</TabsTrigger>
        <TabsTrigger value="log">日志</TabsTrigger>
      </TabsList>
      <TabsContent value="result">
        <section class="detail-section" aria-label="执行回执">
          <div class="detail-section-title"><ClipboardList :size="15" /><h3>执行回执</h3></div>
          <dl class="detail-grid">
            <div><dt>轮次</dt><dd class="mono">{{ round.id }}</dd></div>
            <div v-if="assistantName"><dt>接手助手</dt><dd>{{ assistantName }}</dd></div>
            <div><dt>运行环境</dt><dd>{{ round.engine }}</dd></div>
            <div><dt>模型</dt><dd>{{ models[round.model] }}</dd></div>
            <div><dt>执行状态</dt><dd :data-status="round.status">{{ statusLabel[round.status] }}</dd></div>
          </dl>
        </section>
        <section v-if="round.channelContext" class="detail-section" aria-label="频道上下文">
          <div class="detail-section-title"><ClipboardList :size="15" /><h3>频道上下文</h3></div>
          <dl class="detail-grid">
            <div><dt>频道</dt><dd>{{ round.channelContext.name }}</dd></div>
            <div><dt>已发布消息</dt><dd>{{ round.channelContext.messageCount }} 条</dd></div>
          </dl>
        </section>
        <section class="detail-section" aria-label="范围与权限">
          <div class="detail-section-title"><Shield :size="15" /><h3>范围与权限</h3></div>
          <dl class="detail-grid">
            <div><dt>实际权限</dt><dd>{{ round.channelContext && round.permission === 'private' ? '频道独立范围' : permissionLabel[round.permission] }}</dd></div>
            <div v-if="round.project"><dt>工程</dt><dd>{{ round.project.name }}</dd></div>
            <div v-if="round.project"><dt>检出</dt><dd class="mono">{{ round.project.branch }} · {{ round.project.revision }}</dd></div>
          </dl>
          <p v-if="round.project" class="detail-path mono"><FolderGit2 :size="14" />{{ round.project.root }}</p>
        </section>
        <section class="detail-section" aria-label="生效的助手设置">
          <div class="detail-section-title"><ClipboardList :size="15" /><h3>生效的助手设置</h3></div>
          <dl v-if="round.configuration" class="detail-grid assistant-run-summary">
            <div v-if="round.configuration.profileInstruction"><dt>Profile 默认</dt><dd>{{ round.configuration.profileInstruction }}</dd></div>
            <div><dt>补充指令</dt><dd>{{ round.configuration.instruction || '未填写' }}</dd></div>
            <div v-if="round.configuration.channelInstruction"><dt>频道指令</dt><dd>{{ round.configuration.channelInstruction }}</dd></div>
            <div v-if="round.configuration.channelDuty"><dt>频道职责</dt><dd>{{ round.configuration.channelDuty }}</dd></div>
            <div><dt>技能</dt><dd>{{ round.configuration.skills.join('、') || '无' }}</dd></div>
            <div v-if="!round.channelContext"><dt>采用记忆</dt><dd>{{ round.configuration.memoryIds.length }} 条</dd></div>
            <div v-if="round.configuration.folders"><dt>权限上限</dt><dd>{{ permissionLimits[round.configuration.permissionLimit] }}</dd></div>
            <div v-if="round.configuration.folders"><dt>文件夹范围</dt><dd>{{ folderSummary(round.configuration.folders) }}</dd></div>
          </dl>
          <p v-else class="field-note">该轮的助手设置未记录。</p>
        </section>
        <section class="detail-section" aria-label="文件结果">
          <div class="detail-section-title"><FileCode2 :size="15" /><h3>文件结果</h3></div>
          <p class="file-state" :data-result="round.file">
            <component :is="round.file === 'denied' || round.file === 'outside' ? SquareX : CheckCircle2" :size="15" aria-hidden="true" />
            {{ fileState }}
          </p>
          <Button v-if="round.project && round.file !== 'none' && round.file !== 'outside'" variant="outline" class="file-button"
            :aria-expanded="fileOpen" @click="fileOpen = !fileOpen">
            <component :is="fileOpen ? ChevronDown : ChevronRight" :size="16" aria-hidden="true" />
            {{ showsDiff ? '查看文件差异' : '查看文件证据' }}
          </Button>
          <p v-if="round.file === 'unattributed'" class="field-note">本轮写入已拒绝。已确认写入数为 0。</p>
          <div v-if="fileOpen && round.project" class="file-snippet">
            <span class="mono">{{ round.filePath ?? round.project.example }}</span>
            <pre v-if="showsDiff" aria-label="示例文件差异"><span class="removed">− {{ excerpt[0] }}</span><span class="added">+ {{ excerpt[1] }}</span></pre>
            <p v-else>已读取该路径。样例源文件保持原样。</p>
          </div>
        </section>
      </TabsContent>
      <TabsContent value="log">
        <section class="detail-section">
          <div class="detail-section-title"><ClipboardList :size="15" /><h3>{{ round.id }} 的日志</h3></div>
          <ol class="round-log">
            <li v-for="(entry, i) in round.activity" :key="i">{{ entry }}</li>
          </ol>
        </section>
      </TabsContent>
    </Tabs>
  </div>
</template>
