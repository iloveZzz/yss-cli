<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Cpu,
  Eye,
  FileCode2,
  GitBranch,
  Layers,
  Lock,
  Mic,
  Monitor,
  OctagonX,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Textarea } from '@/components/ui/textarea'
import {
  activeConversation,
  activeHost,
  addAudit,
  emergencyStopConversation,
  formatCountdown,
  getHostL2Remaining,
  lockHostL2Window,
  requestBiometric,
  sendMobileInstruction,
  showToast,
  store,
  type GuideMode,
} from '@/data/prototype-store'

const conv = activeConversation
const host = activeHost

const selectedOptionIdx = ref(0)
const isHoldingMic = ref(false)
const micSeconds = ref(0)
let micTimer: ReturnType<typeof setInterval> | null = null

const isHostOffline = computed(() => host.value?.status === 'offline')
const isFingerprintMismatch = computed(() => host.value?.status === 'fingerprint_mismatch')
const isRunning = computed(() => conv.value.roundStatus === 'running')
const isSuspendedOrWaiting = computed(
  () =>
    conv.value.roundStatus === 'waitingInput' ||
    conv.value.roundStatus === 'suspended' ||
    conv.value.projection.humanHandoff,
)
const hostL2Remaining = computed(() => (host.value ? getHostL2Remaining(host.value.id) : 0))
const runningDelegationsCount = computed(
  () => conv.value.delegations.filter((d) => d.status === 'running').length,
)

function startHoldToTalk() {
  isHoldingMic.value = true
  micSeconds.value = 1
  if (micTimer) clearInterval(micTimer)
  micTimer = setInterval(() => {
    micSeconds.value += 1
  }, 1000)
}

function finishHoldToTalk(cancel = false) {
  if (!isHoldingMic.value) return
  isHoldingMic.value = false
  if (micTimer) {
    clearInterval(micTimer)
    micTimer = null
  }
  if (cancel) {
    showToast('已上滑取消语音输入，原输入框草稿未变动（AC-13）。', 'info')
    return
  }
  const sampleAsr =
    conv.value.id === 'conv-dsh-ui'
      ? '请核对 OrderConfirmModal 在 390px 窄屏下的按钮间距和焦点返回'
      : '请给 OrderInventoryService.tryDeduct 补一条并发重放 requestId 单测，先不提交 Git'
  conv.value.mobileDraft = conv.value.mobileDraft
    ? `${conv.value.mobileDraft} ${sampleAsr}`
    : sampleAsr
  showToast('端侧原生 ASR 已追加转写进输入框，请核对术语后再手动发送。', 'success')
}

function handleApproveCard(approve: boolean) {
  const card = conv.value.approval
  const h = host.value
  if (!card || !h || card.status !== 'pending') return
  if (store.clientOffline || h.status === 'offline') {
    showToast('当前离线，无法提交审批。', 'warning')
    return
  }
  if (h.stalled) {
    showToast('主机处于停滞态（stalled），拒绝审批写入，仅放行 L0 急停（AC-19）。', 'danger')
    return
  }

  if (!approve) {
    card.status = 'rejected'
    card.resolvedBy = '移动端（iPhone 16 Pro）'
    conv.value.roundStatus = 'stopped'
    addAudit(card.level, h.alias, `拒绝审批：${card.title}`, '已拒绝并中止对应操作')
    showToast('已拒绝该审批并安全停止对应操作。', 'warning')
    return
  }

  if (card.level === 'L1') {
    const chosen = card.options?.[selectedOptionIdx.value] ?? '已确认'
    card.status = 'approved'
    card.resolvedBy = '移动端（iPhone 16 Pro）'
    card.resolvedNote = `已答复：${chosen}`
    conv.value.roundStatus = 'running'
    conv.value.messages.push({
      id: `ans-${Date.now()}`,
      role: 'user',
      text: `【答复待确认问题】${chosen}`,
      time: '刚刚',
    })
    addAudit('L1', h.alias, `答复业务提问（${conv.value.botName}）`, chosen)
    showToast('业务答复已送达主机，Bot 继续推进本轮。', 'success')
    return
  }

  if (card.level === 'L2') {
    requestBiometric(
      'L2',
      h.id,
      `L2 生物识别核验（${h.alias} 固定 10 分钟窗）`,
      `确认批准「${card.title}」？核验通过将开启归属于此主机的固定 10 分钟 L2 提权窗（不跨主机共享、不滑动顺延）。`,
      'L2 受控写入 / 纯业务挂起',
      () => {
        card.status = 'approved'
        card.resolvedBy = '移动端（iPhone 16 Pro · L2 生物识别 + TOCTOU 复核通过）'
        card.resolvedNote =
          card.kind === 'mandateSuspended'
            ? `已按选项恢复 Mandate（不扩路径不加预算）：${card.options?.[selectedOptionIdx.value] ?? '推荐方案'}`
            : '已批准本轮已确认范围文件写入'
        conv.value.roundStatus = 'running'
        conv.value.messages.push({
          id: `l2-${Date.now()}`,
          role: 'system',
          text: `已通过 L2 生物识别审批与 TOCTOU 复核（deviceId: ${store.deviceId}）：${card.resolvedNote}`,
          time: '刚刚',
        })
        addAudit('L2', h.alias, `批准 ${card.title}`, '已放行（单机固定 10 分钟 L2 窗生效）')
        showToast('L2 审批与 TOCTOU 复核通过，Bot 恢复执行。', 'success')
      },
    )
    return
  }

  if (card.level === 'L3') {
    if (!h.deviceHighPrivilege) {
      showToast('本设备尚未获此主机本机勾选 L3 高权授信，请在桌面设置或无头终端开启。', 'danger')
      return
    }
    requestBiometric(
      'L3',
      h.id,
      'L3 桌面高权 · 强制单次生物识别核验',
      `确认批准「${card.title}」？L3 动作永不复用 L2 提权窗、禁止设备密码绕过，执行前服务端终态复核 L3 授信与 TOCTOU。`,
      'L3 桌面高权（单次核验）',
      () => {
        card.status = 'approved'
        card.resolvedBy = '移动端（iPhone 16 Pro · L3 单次强核验）'
        card.resolvedNote = '已通过 L3 单次生物识别核验并放行本次桌面高权操作'
        conv.value.roundStatus = 'running'
        conv.value.messages.push({
          id: `l3-${Date.now()}`,
          role: 'system',
          text: `已通过 L3 强制单次生物识别放行（deviceId: ${store.deviceId}），桌面端执行受控前景观测。`,
          time: '刚刚',
        })
        addAudit('L3', h.alias, `放行 ${card.title}`, '已通过单次生物识别与终态复核')
        showToast('L3 高权审批已放行并写入全量审计日志。', 'success')
      },
    )
  }
}

function handlePromoteL1Draft() {
  const h = host.value
  const draft = conv.value.l1DraftCard
  if (!h || !draft || draft.status !== 'draft') return
  if (!h.deviceHighPrivilege) {
    showToast('从 L1-Draft 签发转正不可变 Mandate 属于 L3 高权，本设备未获该主机 L3 授信（MOB-18）。', 'danger')
    return
  }
  requestBiometric(
    'L3',
    h.id,
    'L3 高权 · 签发不可变 Mandate（单次强核验）',
    `将「${draft.title}」转正为不可变 Mandate（自动多轮写盘 + 必跑验证 ${draft.verifierCommand}）？须独立单次生物识别核验（MOB-18）。`,
    'L3 · L1-Draft 签发 Mandate',
    () => {
      draft.status = 'promoted'
      addAudit('L3', h.alias, `签发 L1-Draft 转正 Mandate（${draft.id}）`, '已通过 L3 单次核验并进入受控队列')
      showToast('已通过 L3 单次生物识别核验，L1-Draft 已签发转正为不可变 Mandate。', 'success')
    },
  )
}

function removeQueuedNote(noteId: string) {
  conv.value.queuedNotes = conv.value.queuedNotes.filter((n) => n.id !== noteId)
  showToast('已撤回该条下轮排队指令。', 'info')
}

function modeMeta(mode: GuideMode) {
  if (mode === 'steer') return { label: 'Steer 轮中注入', short: 'Steer', hint: '默认 · 下一步注入' }
  if (mode === 'queue') return { label: 'Queue 下轮排队', short: 'Queue', hint: '落盘等本轮结束' }
  return { label: 'Interrupt 中止改向', short: 'Interrupt', hint: '两阶段停旧开新' }
}

function switchDegradedToInterrupt(text: string, linkedQueueNoteId?: string) {
  store.pendingInterruptText = text
  store.pendingInterruptDropQueueId = linkedQueueNoteId ?? ''
  store.showInterruptConfirm = true
}
</script>

<template>
  <div class="flex flex-col h-full bg-[#F5F5F6]">
    <!-- Top Context Bar -->
    <div class="yss-glass-header sticky top-0 z-20 px-3 pt-2.5 pb-2 border-b border-[#E4E6EB] space-y-2">
      <div class="flex items-center justify-between gap-1.5">
        <div class="flex items-center gap-1 min-w-0">
          <Button
            variant="ghost"
            size="icon"
            class="h-9 w-9 rounded-lg text-[#171A20] shrink-0"
            aria-label="返回收件箱"
            @click="store.activeTab = 'inbox'"
          >
            <ChevronLeft class="w-5 h-5" />
          </Button>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="text-[14px] font-semibold text-[#171A20] truncate">{{ conv.botName }}</span>
              <Badge variant="outline" class="text-[10px] h-4 px-1.5 bg-white border-[#E4E6EB] text-[#62666C] shrink-0">
                {{ conv.hostKind.toUpperCase() }} {{ conv.hostVersion }}
              </Badge>
            </div>
            <div class="flex items-center gap-1 text-[11px] text-[#62666C] truncate">
              <Monitor class="w-3 h-3 shrink-0" />
              <span class="truncate">{{ host?.alias }}</span>
              <span v-if="host?.desktopWindowHiddenToTray" class="text-emerald-700 font-medium">· 隐藏保活中</span>
            </div>
          </div>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <Button
            v-if="conv.projection.available"
            variant="outline"
            size="icon"
            class="h-9 w-9 rounded-lg bg-white/90 border-[#E4E6EB] text-[#0F766E] relative"
            aria-label="打开轻量检查点画面预览"
            @click="store.showProjectionSheet = true"
          >
            <Eye class="w-4 h-4" />
            <span class="w-2 h-2 rounded-full bg-emerald-500 absolute top-1.5 right-1.5" />
          </Button>
          <Button
            v-if="conv.delegations.length > 0"
            variant="outline"
            size="icon"
            class="h-9 w-9 rounded-lg bg-white/90 border-[#E4E6EB] text-[#3E6AE1] relative"
            aria-label="查看委派树"
            @click="store.showDelegationSheet = true"
          >
            <GitBranch class="w-4 h-4" />
            <span
              v-if="runningDelegationsCount > 0"
              class="min-w-4 h-4 px-1 rounded-full bg-[#3E6AE1] text-white text-[9px] flex items-center justify-center absolute -top-1 -right-1"
            >
              {{ runningDelegationsCount }}
            </span>
          </Button>
          <Button
            variant="outline"
            size="icon"
            class="h-9 w-9 rounded-lg bg-white/90 border-[#E4E6EB] text-[#25272B]"
            aria-label="会话模型与权限设置"
            @click="store.showSessionSettingsSheet = true"
          >
            <Settings2 class="w-4 h-4" />
          </Button>
          <Button
            v-if="isRunning || conv.roundStatus === 'waitingInput' || conv.roundStatus === 'suspended'"
            size="sm"
            variant="destructive"
            class="h-9 px-2.5 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white text-[12px] font-medium gap-1"
            :disabled="isHostOffline || store.clientOffline"
            @click="emergencyStopConversation(conv)"
          >
            <OctagonX class="w-3.5 h-3.5" />
            <span>急停</span>
          </Button>
        </div>
      </div>

      <!-- Status & Per-Host L2 Window Pill Strip -->
      <div class="flex items-center justify-between gap-2 px-1 text-[11px]">
        <div class="flex items-center gap-1.5 min-w-0">
          <Badge
            variant="outline"
            class="text-[10px] h-5 px-1.5 gap-1"
            :class="
              conv.permissionMode === 'fullAccess'
                ? 'bg-red-50 text-red-700 border-red-200'
                : conv.permissionMode === 'requestEdit'
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-white text-[#62666C] border-[#E4E6EB]'
            "
          >
            <ShieldAlert v-if="conv.permissionMode === 'fullAccess'" class="w-3 h-3" />
            <ShieldCheck v-else class="w-3 h-3" />
            {{
              conv.permissionMode === 'fullAccess'
                ? 'L3 完全访问'
                : conv.permissionMode === 'requestEdit'
                  ? '先询问写入'
                  : '只读模式'
            }}
          </Badge>
          <Badge variant="outline" class="text-[10px] h-5 px-1.5 bg-white border-[#E4E6EB] text-[#62666C]">
            {{ conv.modelName }}
          </Badge>
        </div>
        <Button
          v-if="hostL2Remaining > 0 && host"
          variant="ghost"
          size="sm"
          class="h-5 px-1.5 text-[10px] text-amber-800 hover:bg-amber-100 rounded gap-1"
          @click="lockHostL2Window(host.id)"
        >
          <Lock class="w-2.5 h-2.5" />
          本机 L2 {{ formatCountdown(hostL2Remaining) }} · 上锁
        </Button>
      </div>
    </div>

    <!-- Network / Stalled / Fingerprint / Desktop Draft Banners -->
    <div class="px-3 pt-2 space-y-1.5 shrink-0">
      <Alert v-if="isFingerprintMismatch" class="bg-red-50 border-red-400 py-2 px-3">
        <ShieldAlert class="w-4 h-4 text-red-700" />
        <AlertTitle class="text-[12px] font-semibold text-red-900">主机公钥指纹突变 · Fail-Closed 已阻断</AlertTitle>
        <AlertDescription class="text-[11px] text-red-800">
          目标主机指纹与配对留存值不符，为防止中间人劫持已强断连接，绝不静默覆盖，请前往目标主机重新扫码配对（E-12）。
        </AlertDescription>
      </Alert>

      <Alert v-else-if="isHostOffline && !store.clientOffline" class="bg-slate-100 border-slate-300 py-2 px-3">
        <WifiOff class="w-4 h-4 text-slate-600" />
        <AlertTitle class="text-[12px] font-semibold text-slate-800">
          目标主机离线 · 上次在线 {{ host?.lastHeartbeat }}
        </AlertTitle>
        <AlertDescription class="text-[11px] text-slate-600">
          当前仅可只读浏览缓存快照；底部输入存为手机本地草稿，主机唤醒上线后请手动核对发送（绝不静默重放）。
        </AlertDescription>
      </Alert>

      <Alert v-if="host?.stalled" class="bg-red-50 border-red-300 py-2 px-3">
        <AlertTriangle class="w-4 h-4 text-red-600" />
        <AlertTitle class="text-[12px] font-semibold text-red-800">主机停滞态（stalled）</AlertTitle>
        <AlertDescription class="text-[11px] text-red-700">
          已拒绝新写入、审批与 interrupt（不半途中止原轮）；顶栏红色「急停」、Mandate 撤权与委派中止仍放行（AC-19）。
        </AlertDescription>
      </Alert>

      <div
        v-if="conv.desktopDraftPreview && !isHostOffline && !store.clientOffline"
        class="rounded-lg bg-blue-50/80 border border-blue-200/80 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] text-[#25272B]"
      >
        <span class="truncate">
          <strong class="text-[#3E6AE1]">桌面端另有未发草稿</strong>：「{{ conv.desktopDraftPreview }}」
        </span>
        <Badge variant="outline" class="text-[10px] bg-white border-blue-200 text-[#3E6AE1] shrink-0">
          按端隔离·不阻塞
        </Badge>
      </div>
    </div>

    <!-- Main Stream -->
    <div class="flex-1 overflow-y-auto px-3 py-3 space-y-3 mobile-scroll">
      <Card
        v-if="conv.delegations.length > 0"
        class="yss-glass-card py-0 gap-0 border-[#3E6AE1]/30 cursor-pointer"
        @click="store.showDelegationSheet = true"
      >
        <CardContent class="p-2.5 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-[12px]">
            <GitBranch class="w-4 h-4 text-[#3E6AE1] shrink-0" />
            <span class="font-medium text-[#171A20]">
              跨 Bot 委派树（{{ runningDelegationsCount }} 运行中 / {{ conv.delegations.length }} 共计）
            </span>
          </div>
          <span class="text-[11px] text-[#3E6AE1] font-medium">查看 / 中止</span>
        </CardContent>
      </Card>

      <Card
        v-if="conv.projection.available"
        class="yss-glass-card py-0 gap-0 border-teal-200 bg-teal-50/50 cursor-pointer"
        @click="store.showProjectionSheet = true"
      >
        <CardContent class="p-2.5 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <Eye class="w-4 h-4 text-teal-700 shrink-0" />
            <div class="min-w-0">
              <div class="text-[12px] font-medium text-teal-950 truncate">
                {{ conv.projection.humanHandoff ? '桌面人工接管中 · 画面已自动脱敏隐藏' : `白名单检查点帧 #${conv.projection.frameIndex} · ${conv.projection.sanitizedDomain}` }}
              </div>
              <div class="text-[10px] text-teal-800/80">仅拉既有检查点 · 只观摩不反控</div>
            </div>
          </div>
          <Badge variant="outline" class="bg-white border-teal-200 text-teal-800 text-[10px] shrink-0">
            预览
          </Badge>
        </CardContent>
      </Card>

      <!-- Messages -->
      <div v-for="msg in conv.messages" :key="msg.id" class="space-y-1.5">
        <div
          v-if="msg.role === 'system'"
          class="text-center text-[11px] text-[#62666C] bg-[#EAECEF] rounded-lg px-3 py-1.5 mx-2"
        >
          {{ msg.text }}
        </div>

        <div v-else-if="msg.role === 'user'" class="flex flex-col items-end gap-1">
          <div v-if="msg.steerBadge" class="flex flex-wrap items-center justify-end gap-1 text-[10px]">
            <Badge
              v-if="msg.steerBadge.mode === 'steer'"
              variant="outline"
              :class="
                msg.steerBadge.status === 'unconsumed_returned'
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-blue-50 text-[#3E6AE1] border-blue-200'
              "
              class="px-1.5 py-0 h-5 gap-1"
            >
              <Sparkles class="w-3 h-3" />
              {{
                msg.steerBadge.status === 'unconsumed_returned'
                  ? 'Steer 未消费 · 已前置退回原设备草稿'
                  : 'Steer 已轮中注入（Pi 1.9.1）'
              }}
            </Badge>
            <Badge
              v-else-if="msg.steerBadge.mode === 'steer_degraded_queue'"
              variant="outline"
              class="bg-amber-50 text-amber-800 border-amber-300 px-1.5 py-0 h-5"
            >
              不支持轮中注入 · 已降级入下轮队列
            </Badge>
            <Badge
              v-else-if="msg.steerBadge.mode === 'interrupt'"
              variant="outline"
              class="bg-red-50 text-red-700 border-red-200 px-1.5 py-0 h-5"
            >
              Interrupt 已中止并改向
            </Badge>
          </div>

          <div class="max-w-[88%] rounded-2xl rounded-tr-sm bg-[#3E6AE1] text-white px-3.5 py-2.5 text-[13px] leading-relaxed shadow-xs">
            {{ msg.text }}
          </div>

          <div v-if="msg.steerBadge?.mode === 'steer_degraded_queue'" class="flex items-center gap-2 text-[11px]">
            <Button
              variant="outline"
              size="sm"
              class="h-7 px-2.5 text-[11px] bg-white border-amber-300 text-amber-900 hover:bg-amber-50"
              @click="switchDegradedToInterrupt(msg.text, msg.steerBadge.linkedQueueNoteId)"
            >
              改用立即中止并改向（自动撤回排队项防重）
            </Button>
          </div>
        </div>

        <div v-else class="yss-glass-card p-3 space-y-2.5">
          <div class="flex items-center justify-between text-[11px] text-[#62666C]">
            <span class="font-medium text-[#171A20]">{{ conv.botName }}</span>
            <span>{{ msg.time }}</span>
          </div>

          <Collapsible v-if="msg.thinking">
            <CollapsibleTrigger as-child>
              <Button
                variant="ghost"
                size="sm"
                class="w-full justify-between h-8 px-2 bg-[#F5F5F6] hover:bg-[#ECEEF2] text-[11px] text-[#62666C] rounded-lg"
              >
                <span class="inline-flex items-center gap-1.5">
                  <Cpu class="w-3.5 h-3.5 text-[#3E6AE1]" />
                  <span>思考过程与推理依据</span>
                </span>
                <ChevronDown class="w-3.5 h-3.5" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent class="mt-1.5 rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] p-2.5 text-[12px] text-[#62666C] leading-relaxed">
              {{ msg.thinking }}
            </CollapsibleContent>
          </Collapsible>

          <div v-if="msg.toolSteps?.length" class="space-y-1">
            <div
              v-for="(step, idx) in msg.toolSteps"
              :key="idx"
              class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
            >
              <div class="flex items-center gap-1.5 min-w-0">
                <CheckCircle2 v-if="step.status === 'done'" class="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <AlertCircle v-else-if="step.status === 'blocked'" class="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span v-else class="w-2.5 h-2.5 rounded-full bg-[#3E6AE1] animate-pulse shrink-0" />
                <span class="font-medium text-[#171A20] truncate">{{ step.name }}</span>
              </div>
              <span class="text-[#62666C] shrink-0">{{ step.duration }}</span>
            </div>
          </div>

          <p class="text-[13px] text-[#25272B] leading-relaxed">{{ msg.text }}</p>

          <div v-if="msg.diffFiles?.length" class="pt-1">
            <Button
              variant="outline"
              size="sm"
              class="w-full justify-between h-9 bg-[#F8F9FB] border-[#E4E6EB] text-[12px]"
              @click="store.showDiffSheet = true"
            >
              <span class="inline-flex items-center gap-1.5 text-[#171A20] font-medium">
                <FileCode2 class="w-4 h-4 text-[#3E6AE1]" />
                查看文件级代码差异（{{ msg.diffFiles.length }} 个文件）
              </span>
              <span class="text-emerald-700 font-mono text-[11px]">
                +{{ msg.diffFiles.reduce((s, f) => s + f.added, 0) }} / -{{ msg.diffFiles.reduce((s, f) => s + f.removed, 0) }}
              </span>
            </Button>
          </div>
        </div>
      </div>

      <!-- L1-Draft Card (MOB-18: L1 read/ignore, L3 single-use promote to Mandate) -->
      <Card v-if="conv.l1DraftCard" class="yss-glass-card py-0 gap-0 border-purple-300 bg-purple-50/30">
        <CardContent class="p-3.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <Badge variant="outline" class="bg-purple-100 text-purple-900 border-purple-300 text-[10px] font-semibold">
              L1-Draft · 转正签发须 L3 单次强刷脸
            </Badge>
            <Badge v-if="conv.l1DraftCard.status === 'promoted'" class="bg-emerald-600 text-white text-[10px]">
              已签发 Mandate
            </Badge>
            <Badge v-else-if="conv.l1DraftCard.status === 'ignored'" variant="outline" class="text-[10px]">
              已忽略
            </Badge>
          </div>
          <div class="text-[13px] font-semibold text-[#171A20]">{{ conv.l1DraftCard.title }}</div>
          <p class="text-[12px] text-[#25272B] leading-relaxed">{{ conv.l1DraftCard.summary }}</p>
          <div v-if="conv.l1DraftCard.status === 'draft'" class="grid grid-cols-2 gap-2 pt-1">
            <Button
              variant="outline"
              class="h-10 bg-white border-[#E4E6EB] text-[12px]"
              @click="
                () => {
                  if (conv.l1DraftCard) conv.l1DraftCard.status = 'ignored'
                  showToast('已忽略该条 L1-Draft（L1 只读操作）。', 'info')
                }
              "
            >
              忽略草案（L1）
            </Button>
            <Button
              class="h-10 bg-[#DC2626] hover:bg-red-700 text-white text-[12px]"
              :disabled="!host?.deviceHighPrivilege || isHostOffline"
              @click="handlePromoteL1Draft"
            >
              单次刷脸签发（L3）
            </Button>
          </div>
        </CardContent>
      </Card>

      <!-- Spec Delivery Frozen Diff & Read-Only Desktop Signoff Banner (MOB-15) -->
      <Card v-if="conv.specDelivery" class="yss-glass-card py-0 gap-0 border-purple-200">
        <CardContent class="p-3 space-y-2.5">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[#171A20]">
              <Layers class="w-4 h-4 text-purple-700" />
              <span>{{ conv.specDelivery.specTitle }}</span>
            </div>
            <Badge variant="outline" class="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]">
              验证通过 · {{ conv.specDelivery.frozenVersion }}
            </Badge>
          </div>

          <Button
            variant="outline"
            size="sm"
            class="w-full justify-between h-9 bg-[#F8F9FB] border-[#E4E6EB] text-[12px]"
            @click="store.showDiffSheet = true"
          >
            <span class="inline-flex items-center gap-1.5 font-medium text-[#171A20]">
              <FileCode2 class="w-4 h-4 text-purple-700" />
              展开冻结候选 Diff（{{ conv.specDelivery.frozenDiffs.length }} 文件）
            </span>
            <span class="text-[11px] text-[#3E6AE1]">逐文件核对</span>
          </Button>

          <div class="space-y-1.5 pt-1">
            <div class="text-[11px] font-medium text-[#62666C]">验收项进度（只读）</div>
            <div
              v-for="ac in conv.specDelivery.acList"
              :key="ac.id"
              class="flex items-center justify-between gap-2 text-[11px] bg-[#F8F9FB] border border-[#E4E6EB] rounded-lg px-2.5 py-1.5"
            >
              <span class="text-[#25272B] truncate">{{ ac.id }} · {{ ac.title }}</span>
              <Badge
                variant="outline"
                class="text-[10px] shrink-0"
                :class="ac.status === 'verified' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'"
              >
                {{ ac.status === 'verified' ? '已自动核验' : '待桌面签收' }}
              </Badge>
            </div>
          </div>

          <div class="rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-2 text-[11px] text-[#62666C] flex items-center gap-1.5">
            <Lock class="w-3.5 h-3.5 shrink-0" />
            <span>原 Spec 逐条 AC 正式人工验收签收收敛在桌面端办理（MOB-15）。</span>
          </div>
        </CardContent>
      </Card>

      <!-- Approval / Question / Mandate Card -->
      <Card
        v-if="conv.approval"
        class="yss-glass-card py-0 gap-0"
        :class="
          conv.approval.status !== 'pending'
            ? 'border-slate-200 opacity-95'
            : conv.approval.level === 'L3'
              ? 'border-red-300 bg-red-50/30'
              : conv.approval.level === 'L2'
                ? 'border-amber-300 bg-amber-50/30'
                : 'border-blue-300 bg-blue-50/20'
        "
      >
        <CardContent class="p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <Badge
              variant="outline"
              class="text-[11px] font-semibold px-2 py-0.5"
              :class="
                conv.approval.level === 'L3'
                  ? 'bg-red-100 text-red-800 border-red-300'
                  : conv.approval.level === 'L2'
                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                    : 'bg-blue-100 text-[#3E6AE1] border-blue-200'
              "
            >
              {{
                conv.approval.level === 'L3'
                  ? 'L3 桌面高权 · 强单次刷脸'
                  : conv.approval.level === 'L2'
                    ? 'L2 本轮写入 · 单机 10m 窗'
                    : 'L1 业务待答'
              }}
            </Badge>
            <span class="text-[10px] font-mono text-[#62666C]">{{ conv.approval.requestId }}</span>
          </div>

          <div class="space-y-1">
            <h3 class="text-[14px] font-semibold text-[#171A20]">{{ conv.approval.title }}</h3>
            <p class="text-[12px] text-[#25272B] leading-relaxed">{{ conv.approval.summary }}</p>
          </div>

          <div v-if="conv.approval.targetPaths?.length" class="space-y-1">
            <div
              v-for="p in conv.approval.targetPaths"
              :key="p"
              class="font-mono text-[11px] bg-white border border-[#E4E6EB] rounded-md px-2 py-1 text-[#25272B] truncate"
            >
              {{ p }}
            </div>
            <Button
              v-if="conv.approval.diffFiles?.length"
              variant="outline"
              size="sm"
              class="w-full h-8 text-[11px] bg-white border-[#E4E6EB] text-[#3E6AE1]"
              @click="store.showDiffSheet = true"
            >
              展开审批前逐文件 Diff 核对
            </Button>
          </div>

          <div
            v-if="conv.approval.commandSummary"
            class="rounded-lg bg-white border border-red-200 px-2.5 py-2 text-[11px] text-[#25272B]"
          >
            {{ conv.approval.commandSummary }}
          </div>

          <div v-if="conv.approval.options?.length && conv.approval.status === 'pending'" class="space-y-1.5">
            <Button
              v-for="(opt, idx) in conv.approval.options"
              :key="idx"
              variant="outline"
              class="w-full h-auto min-h-11 justify-start text-left whitespace-normal px-3 py-2 text-[12px]"
              :class="selectedOptionIdx === idx ? 'bg-blue-50 border-[#3E6AE1] text-[#171A20] font-medium' : 'bg-white border-[#E4E6EB] text-[#25272B]'"
              @click="selectedOptionIdx = idx"
            >
              <span
                class="w-4 h-4 rounded-full border mr-2 shrink-0 inline-flex items-center justify-center"
                :class="selectedOptionIdx === idx ? 'border-[#3E6AE1] bg-[#3E6AE1]' : 'border-[#9CA3AF]'"
              >
                <span v-if="selectedOptionIdx === idx" class="w-1.5 h-1.5 rounded-full bg-white" />
              </span>
              <span>{{ opt }}</span>
            </Button>
          </div>

          <!-- Action Buttons or Resolved/Opposite-Conflict Banner -->
          <div v-if="conv.approval.status === 'pending'" class="space-y-2 pt-1">
            <Alert
              v-if="conv.approval.level === 'L3' && !host?.deviceHighPrivilege"
              class="bg-red-50 border-red-200 py-2 px-2.5"
            >
              <Lock class="w-4 h-4 text-red-600" />
              <AlertDescription class="text-[11px] text-red-800">
                本设备未获「{{ host?.alias }}」的 L3 高权授信，请在目标主机本机管理面开启后再试。
              </AlertDescription>
            </Alert>
            <div class="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                class="h-11 rounded-lg bg-white border-[#E4E6EB] text-[#25272B] text-[13px]"
                :disabled="isHostOffline || store.clientOffline"
                @click="handleApproveCard(false)"
              >
                拒绝并中止
              </Button>
              <Button
                class="h-11 rounded-lg text-white text-[13px] font-medium"
                :class="
                  conv.approval.level === 'L3'
                    ? 'bg-[#DC2626] hover:bg-red-700'
                    : 'bg-[#3E6AE1] hover:bg-[#335AC4]'
                "
                :disabled="isHostOffline || store.clientOffline || (conv.approval.level === 'L3' && !host?.deviceHighPrivilege)"
                @click="handleApproveCard(true)"
              >
                {{
                  conv.approval.level === 'L3'
                    ? '单次刷脸批准 L3'
                    : conv.approval.level === 'L2'
                      ? hostL2Remaining > 0
                        ? '确认批准（复用窗）'
                        : '刷脸批准 L2'
                      : '提交答复'
                }}
              </Button>
            </div>
          </div>

          <div
            v-else-if="conv.approval.oppositeConflictWarning"
            class="rounded-lg bg-red-50 text-red-900 border border-red-300 px-3 py-2.5 text-[12px] flex items-start gap-2"
          >
            <AlertTriangle class="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div class="space-y-0.5">
              <div class="font-semibold">相反结论并发冲突警示（E-09）</div>
              <div class="text-[11px] leading-relaxed">{{ conv.approval.oppositeConflictWarning }}</div>
            </div>
          </div>

          <div
            v-else
            class="rounded-lg px-3 py-2 text-[12px] flex items-start gap-2"
            :class="
              conv.approval.status === 'rejected'
                ? 'bg-red-50 text-red-800 border border-red-200'
                : 'bg-emerald-50 text-emerald-900 border border-emerald-200'
            "
          >
            <CheckCircle2 class="w-4 h-4 shrink-0 mt-0.5" />
            <div class="space-y-0.5">
              <div class="font-semibold">
                {{
                  conv.approval.status === 'resolved_by_other'
                    ? `已由 ${conv.approval.resolvedBy} 办理（只读同步）`
                    : conv.approval.status === 'rejected'
                      ? `已拒绝 · ${conv.approval.resolvedBy}`
                      : `已办理 · ${conv.approval.resolvedBy}`
                }}
              </div>
              <div v-if="conv.approval.resolvedNote" class="text-[11px] opacity-90">
                {{ conv.approval.resolvedNote }}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <!-- Persistent Queued Notes -->
      <Card v-if="conv.queuedNotes.length > 0" class="yss-glass-card py-0 gap-0">
        <CardContent class="p-3 space-y-2">
          <div class="flex items-center justify-between text-[11px]">
            <span class="font-semibold text-[#171A20]">
              下轮补充队列（{{ conv.queuedNotes.length }}/5 · 自动续跑强制只读）
            </span>
          </div>
          <div
            v-for="qn in conv.queuedNotes"
            :key="qn.id"
            class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] px-2.5 py-2 flex items-start justify-between gap-2 text-[12px]"
          >
            <div class="space-y-0.5 min-w-0">
              <div class="flex items-center gap-1.5">
                <Badge v-if="qn.degradedFromSteer" variant="outline" class="text-[9px] h-4 px-1 bg-amber-50 text-amber-800 border-amber-200">
                  来自 Steer 降级
                </Badge>
                <span class="text-[10px] text-[#62666C]">{{ qn.createdAt }}</span>
              </div>
              <p class="text-[#25272B] leading-snug break-words">{{ qn.text }}</p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              class="h-8 w-8 text-[#62666C] hover:text-red-600 shrink-0"
              aria-label="撤回排队项"
              @click="removeQueuedNote(qn.id)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>

    <!-- Bottom Composer -->
    <div class="bg-white border-t border-[#E4E6EB] px-3 pt-2 pb-2.5 space-y-2 shrink-0">
      <div
        v-if="conv.unconsumedSteerNotice"
        class="rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-1.5 flex items-start justify-between gap-2 text-[11px] text-amber-900"
      >
        <span>{{ conv.unconsumedSteerNotice }}</span>
        <Button variant="ghost" size="icon" class="h-6 w-6 shrink-0 text-amber-800" aria-label="关闭提示" @click="conv.unconsumedSteerNotice = undefined">
          <X class="w-3.5 h-3.5" />
        </Button>
      </div>

      <div
        v-if="conv.partialInterruptNotice"
        class="rounded-lg bg-red-50 border border-red-300 px-2.5 py-1.5 flex items-start justify-between gap-2 text-[11px] text-red-900"
      >
        <span>{{ conv.partialInterruptNotice }}</span>
        <Button variant="ghost" size="icon" class="h-6 w-6 shrink-0 text-red-800" aria-label="关闭部分成功提示" @click="conv.partialInterruptNotice = undefined">
          <X class="w-3.5 h-3.5" />
        </Button>
      </div>

      <div
        v-if="!isHostOffline && !store.clientOffline && conv.id === 'conv-linux-offline' && conv.mobileDraft.trim()"
        class="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-[11px] text-emerald-900"
      >
        主机已重新在线：离线期间保存的本地草稿未自动重放，请核对最新进展后手动发送。
      </div>

      <!-- Suspended / WaitingInput Guard Notice (B-06) -->
      <div
        v-if="isSuspendedOrWaiting"
        class="rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-1.5 text-[11px] text-[#62666C] flex items-center justify-between gap-2"
      >
        <span>挂起/审批/接管态禁止 Steer，请先办理卡片或急停</span>
        <Badge variant="outline" class="text-[9px] bg-white shrink-0">仅允许排队/办理</Badge>
      </div>

      <!-- 3-Mode Switcher -->
      <div v-else-if="isRunning" class="flex items-center justify-between gap-1.5">
        <div class="flex items-center gap-1 bg-[#F5F5F6] p-0.5 rounded-lg border border-[#E4E6EB]">
          <Button
            v-for="m in (['steer', 'queue', 'interrupt'] as GuideMode[])"
            :key="m"
            size="sm"
            variant="ghost"
            class="h-7 px-2.5 rounded-md text-[11px] font-medium"
            :class="
              store.guideMode === m
                ? m === 'interrupt'
                  ? 'bg-red-600 text-white hover:bg-red-700 hover:text-white'
                  : 'bg-white text-[#3E6AE1] shadow-xs hover:bg-white'
                : 'text-[#62666C] hover:text-[#171A20]'
            "
            @click="store.guideMode = m"
          >
            {{ modeMeta(m).short }}
          </Button>
        </div>
        <span class="text-[10px] text-[#62666C] truncate">
          {{
            store.guideMode === 'steer' && conv.hostKind === 'dsh'
              ? 'DSH 自动降级入 Queue'
              : modeMeta(store.guideMode).hint
          }}
        </span>
      </div>

      <!-- Hold-to-Talk Bar -->
      <div
        v-if="isHoldingMic"
        class="rounded-xl bg-[#3E6AE1] text-white px-3.5 py-2.5 flex items-center justify-between gap-2"
      >
        <div class="flex items-center gap-2 text-[12px] font-medium">
          <Mic class="w-4 h-4 animate-pulse" />
          <span>端侧 ASR 聆听中 {{ micSeconds }}s · 上滑取消</span>
        </div>
        <div class="flex items-center gap-1.5">
          <Button size="sm" variant="ghost" class="h-7 px-2 text-white/90 hover:bg-white/15 hover:text-white text-[11px]" @click="finishHoldToTalk(true)">
            上滑取消
          </Button>
          <Button size="sm" class="h-7 px-2.5 bg-white text-[#3E6AE1] hover:bg-blue-50 text-[11px] font-semibold" @click="finishHoldToTalk(false)">
            完成转写
          </Button>
        </div>
      </div>

      <div class="flex items-end gap-2">
        <Button
          variant="outline"
          size="icon"
          class="h-11 w-11 rounded-xl border-[#E4E6EB] bg-[#F5F5F6] text-[#171A20] shrink-0"
          aria-label="按住说话语音转文字"
          @click="!isHoldingMic ? startHoldToTalk() : finishHoldToTalk(false)"
        >
          <Mic class="w-4 h-4 text-[#3E6AE1]" />
        </Button>

        <Textarea
          v-model="conv.mobileDraft"
          rows="1"
          :placeholder="
            store.clientOffline || isHostOffline
              ? '离线中：输入自动暂存手机本地草稿…'
              : isRunning
                ? `以 ${modeMeta(store.guideMode).label} 发送纠偏或补充…`
                : '输入任务指令，或点左侧麦克风语音转文字…'
          "
          class="min-h-11 max-h-24 py-2.5 px-3 text-[16px] leading-snug rounded-xl bg-[#F5F5F6] border-[#E4E6EB] resize-none"
        />

        <Button
          size="icon"
          class="h-11 w-11 rounded-xl text-white shrink-0"
          :class="
            store.clientOffline || isHostOffline
              ? 'bg-slate-400 hover:bg-slate-400'
              : isRunning && store.guideMode === 'interrupt'
                ? 'bg-[#DC2626] hover:bg-red-700'
                : 'bg-[#3E6AE1] hover:bg-[#335AC4]'
          "
          :disabled="!conv.mobileDraft.trim()"
          aria-label="发送指令"
          @click="sendMobileInstruction(conv)"
        >
          <ArrowUp v-if="isRunning" class="w-5 h-5" />
          <Send v-else class="w-4 h-4" />
        </Button>
      </div>
    </div>
  </div>
</template>
