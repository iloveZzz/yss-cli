<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  RefreshCw,
  Database,
  Monitor,
  Smartphone,
  ShieldCheck,
  Package,
  HardDrive,
  Terminal,
  GitBranch,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import SingleSelect from '@/components/SingleSelect.vue'
import Status from './Status.vue'
import PageHead from './PageHead.vue'
import SectionTabs from './SectionTabs.vue'
import { view, setTab, go, options, readAt, refresh, busy, notify, savedModel as saved } from './state'

const sections = [
  '本机与诊断',
  'Pi 与扩展',
  '桌面控制',
  '移动设备',
  '备份与恢复',
  '存储维护',
  '工程维护',
  '研发关联',
]
const index = computed(() => Math.max(0, sections.indexOf(view.tab)))
const sectionsInfo = [
  {
    icon: Monitor,
    title: '本机工作台',
    rows: [
      ['运行环境', 'macOS · Apple Silicon', '正常'],
      ['数据目录', '~/Library/Application Support/YSS', '可用'],
      ['工作台服务', '本机回环连接', '已连接'],
    ],
  },
  {
    icon: Package,
    title: 'Pi 与扩展',
    rows: [
      ['运行策略', '仅工作区 · 受控文件工具', '正常'],
      ['角色预设', '已读取工程与用户目录', '可用'],
      ['模型与凭证', '仅展示连接状态', '已连接'],
    ],
  },
  {
    icon: ShieldCheck,
    title: '桌面控制',
    rows: [
      ['屏幕录制', '用于查看指定窗口', '未授权'],
      ['辅助功能', '用于受控操作', '未授权'],
    ],
  },
  {
    icon: Smartphone,
    title: '已配对移动设备',
    rows: [
      ['工作手机', '最近连接 13:45 · 仅查看', '已连接'],
      ['测试设备', '上次在线 昨天 · 仅查看', '已离线'],
    ],
  },
  {
    icon: Database,
    title: '备份与恢复',
    rows: [
      ['最近备份', '今天 09:30 · 84 MB', '已完成'],
      ['备份目录', '~/Documents/YSS/Backups', '可用'],
    ],
  },
  {
    icon: HardDrive,
    title: '存储维护',
    rows: [
      ['工作台数据', '1.24 GB · 本机记录', '正常'],
      ['附件与快照', '820 MB', '正常'],
      ['本地缓存', '160 MB', '正常'],
    ],
  },
  { icon: Terminal, title: '初始化工程', rows: [['YSS CLI', '本机命令', '可用']] },
  {
    icon: GitBranch,
    title: '研发关联',
    rows: [
      ['GitHub', '已关联 3 个仓库', '已连接'],
      ['GitLab', '已关联 3 个仓库', '已连接'],
    ],
  },
]
const info = computed(() => sectionsInfo[index.value])
const model = ref(saved.value)
const directory = ref('')
const profile = ref('业务规格与原型（Spec）')
const preview = ref(false)
const details = [
  '查看工具说明',
  '查看运行策略',
  '查看授权说明',
  '查看设备权限',
  '预览备份',
  '查看占用详情',
  '预览初始化',
  '查看仓库来源',
]
const guidance = [
  '本机诊断展示命令是否可用。原型中的检测结果来自示例数据。',
  '仅工作区模式限制可用的文件范围。本次预览不会安装或启用扩展。',
  '屏幕录制与辅助功能分别授权。未授权时无法操作窗口。预览不会打开系统设置。',
  '仅查看设备可以阅读同步内容，不能代替本机授予更高权限。预览不生成配对凭据。',
  '备份范围包含工作台登记、规格与执行历史。工程源码不包含在本次备份中。预览不会生成备份。',
  '附件与快照占 820 MB，本地缓存占 160 MB，其他记录约 260 MB。此处不执行清理。',
  '请核对目标目录与角色类型。原型不会创建文件。',
  '在 PR/MR 的仓库来源中，可以按仓库筛选已读取的记录。',
]
</script>
<template>
  <PageHead sub="本机配置与运行状态">
    <Button v-if="index === 0" variant="outline" :disabled="busy" @click="refresh"
      ><RefreshCw :class="{ spin: busy }" />{{ busy ? '诊断中' : '重新诊断' }}</Button
    >
  </PageHead>
  <SectionTabs
    :model-value="sections[index]"
    :labels="sections"
    label="设置分类"
    @update:model-value="setTab"
  />
  <div class="settings-grid">
    <Card class="panel">
      <header>
        <component :is="info.icon" />
        <h2>{{ info.title }}</h2>
        <span class="meta">最近读取 {{ readAt }}</span>
      </header>
      <div class="body-pad">
        <div v-for="row in info.rows" :key="row[0]" class="line setting">
          <strong>{{ row[0] }}</strong><span class="meta">{{ row[1] }}</span
          ><Status :value="row[2]" />
        </div>
        <template v-if="index === 6">
          <div>
            <Label for="root">工程目录</Label
            ><Input id="root" v-model="directory" placeholder="/Users/demo/Projects/example" />
          </div>
          <div>
            <Label for="profile">角色类型</Label
            ><SingleSelect
              id="profile"
              v-model="profile"
              :options="options(['业务规格与原型（Spec）', '前端研发', '后端研发'])"
            />
          </div>
        </template>
        <Button variant="outline" :disabled="index === 6 && !directory.trim()" @click="preview = true"
          >{{ details[index] }}<ArrowRight
        /></Button>
      </div>
    </Card>
    <Card v-if="index === 0" class="panel">
      <header>
        <Terminal />
        <h2>本机工具</h2>
      </header>
      <div class="body-pad">
        <div
          v-for="tool in ['YSS CLI', 'Git', 'Node.js', 'Pi', 'MiniMax Code', 'DeepSeek Harness']"
          :key="tool"
          class="line setting"
        >
          <strong>{{ tool }}</strong><Status :value="tool === 'DeepSeek Harness' ? '未配置' : '可用'" />
        </div>
      </div>
    </Card>
    <Card v-if="index === 1" class="panel">
      <header><h2>OpenUI 视图编排模型</h2></header>
      <div class="body-pad">
        <div>
          <Label for="model">首选模型</Label
          ><SingleSelect
            id="model"
            v-model="model"
            :options="options(['跟随工作台', 'Magpie · group~yss', '本地示例 · Qwen'])"
          />
        </div>
        <p class="meta">选择仅在本次预览中保存，刷新后重置。不会启动模型。</p>
        <div class="tools">
          <Button variant="outline" :disabled="saved === model" @click="model = saved">取消修改</Button>
          <Button
            :disabled="saved === model"
            @click="
              () => {
                saved = model
                notify('已保存本次预览的模型选择')
              }
            "
            >保存设置</Button
          >
        </div>
      </div>
    </Card>
  </div>
  <Dialog v-model:open="preview"
    ><DialogContent class="popup"
      ><DialogTitle>{{ details[index] }}</DialogTitle>
      <DialogDescription>{{ guidance[index] }}</DialogDescription>
      <div v-if="index === 6" class="callout">{{ directory }} · {{ profile }}</div>
      <Button
        v-if="index === 7"
        @click="
          () => {
            preview = false
            go('merge-requests')
          }
        "
        >打开 PR/MR</Button
      >
      <Button variant="outline" @click="preview = false">关闭</Button>
    </DialogContent></Dialog
  >
</template>
