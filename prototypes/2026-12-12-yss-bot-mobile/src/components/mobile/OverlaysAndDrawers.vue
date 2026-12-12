<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  FileCode2,
  Fingerprint,
  GitBranch,
  Layers,
  Lock,
  Monitor,
  OctagonX,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from '@lucide/vue'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  activeConversation,
  activeHost,
  activeHosts,
  addAudit,
  cancelBiometric,
  completeBiometricSuccess,
  confirmInterruptAndRelaunch,
  emergencyStopConversation,
  getHost,
  openConversation,
  requestBiometric,
  showToast,
  store,
  type PermissionMode,
} from '@/data/prototype-store'

const conv = activeConversation
const host = activeHost

const compareFrameMode = ref<'after' | 'before'>('after')
const qrExpiredSim = ref(false)
const qrUsedSim = ref(false)

// New Session Form (MOB-13 / MOB-16)
const newSessionTitle = ref('')
const newSessionHostId = ref('host-mbp')
const newSessionBotDefaultFull = ref(true)
const newSessionModel = ref('claude-sonnet-4.5')

// New Spec Delivery Form (MOB-18 · L3)
const deliveryHostId = ref('host-mini')
const deliverySpecTitle = ref('订单退款幂等补偿 Spec v2（已采用）')
const deliveryProject = ref('yss-order-service')
const deliveryBotName = ref('Spec 交付编排器')
const deliveryAcs = ref(['AC-01 重复退款拦截', 'AC-02 部分退款尾差核对'])

const isConvLockedForSettings = computed(
  () => conv.value.roundStatus === 'running' || conv.value.roundStatus === 'waitingInput' || conv.value.roundStatus === 'suspended',
)

const activeDiffFiles = computed(() => {
  if (conv.value.specDelivery?.frozenDiffs.length) return conv.value.specDelivery.frozenDiffs
  if (conv.value.approval?.diffFiles?.length) return conv.value.approval.diffFiles
  for (const m of [...conv.value.messages].reverse()) {
    if (m.diffFiles?.length) return m.diffFiles
  }
  return []
})

function switchPermission(nextMode: PermissionMode) {
  const h = host.value
  if (!h) return
  if (isConvLockedForSettings.value) {
    showToast('会话处于运行中或挂起态，锁定禁止修改模型与权限档位（FR-03.2）。', 'warning')
    return
  }
  if (store.clientOffline || h.status === 'offline') {
    showToast('当前离线，无法变更权限档位。', 'warning')
    return
  }
  if (nextMode === 'fullAccess') {
    if (!h.deviceHighPrivilege) {
      showToast('本设备未获该主机 L3 高权授信，禁止远程切换 fullAccess（AC-09）。', 'danger')
      return
    }
    requestBiometric(
      'L3',
      h.id,
      'L3 高权 · 强制单次生物识别核验',
      `确认将「${conv.value.botName}」当前会话切换为完全访问（fullAccess）？此操作不复用 L2 提权窗、禁止设备密码绕过，切入后同主手机同会话续发可免重复刷脸（MOB-16）。`,
      'L3 切换 fullAccess（单次强核验）',
      () => {
        conv.value.permissionMode = 'fullAccess'
        conv.value.fullAccessVerifiedByMobile = true
        addAudit('L3', h.alias, `切换会话权限为 fullAccess（${conv.value.botName}）`, '已通过单次生物识别')
        showToast('已通过 L3 单次生物识别核验并切换至 fullAccess。', 'warning')
      },
    )
    return
  }
  conv.value.permissionMode = nextMode
  addAudit('L1', h.alias, `切换会话权限为 ${nextMode}（${conv.value.botName}）`, '已生效')
  showToast(`已切换当前会话权限为：${nextMode === 'readOnly' ? '只读模式' : '先询问写入'}`, 'success')
}

function stopDelegation(delId: string) {
  const target = conv.value.delegations.find((d) => d.id === delId)
  if (!target || target.status !== 'running') return
  target.status = 'stopped'
  target.summary = '已由移动端 L0 应急中止。'
  addAudit('L0', host.value?.alias ?? '主机', `中止子委派（${target.botName}）`, '已中止，其余子任务不受影响')
  showToast(`已中止子委派「${target.botName}」，其余子任务继续运行。`, 'warning')
}

function stopAllDelegations() {
  let count = 0
  for (const d of conv.value.delegations) {
    if (d.status === 'running') {
      d.status = 'stopped'
      d.summary = '已由移动端批量应急中止。'
      count += 1
    }
  }
  if (count > 0) {
    addAudit('L0', host.value?.alias ?? '主机', `批量中止全部运行中委派（${count} 个）`, '全部中止')
    showToast(`已紧急中止全部 ${count} 个运行中子委派（含 stalled 态放行）。`, 'warning')
  }
}

function refreshProjectionFrame() {
  if (conv.value.projection.humanHandoff) {
    showToast('桌面处于人工接管态，服务端零截屏保护生效中。', 'info')
    return
  }
  conv.value.projection.frameIndex += 1
  conv.value.projection.updatedAt = '刚刚'
  showToast(`已从主机拉取既有白名单检查点帧 #${conv.value.projection.frameIndex}（绝不抓取实时桌面全屏）。`, 'success')
}

function simulateScanPairing() {
  const mbp = getHost('host-mbp')
  if (!mbp) return
  if (qrExpiredSim.value || qrUsedSim.value) {
    showToast('配对码已过期或已被使用，请在目标主机本机管理面重新生成 120s 一次性码（E-02 / AC-03）。', 'danger')
    return
  }
  if (mbp.pairedCount >= mbp.maxPaired) {
    showToast('目标主机已满 5 台配额上限，请先在本机管理面吊销闲置设备（E-01 / AC-03）。', 'warning')
    return
  }
  mbp.pairedCount += 1
  qrUsedSim.value = true
  addAudit('L0', mbp.alias, '模拟新设备扫码完成 E2EE 配对', `已配对 ${mbp.pairedCount}/${mbp.maxPaired} 台（默认关闭 L3）`)
  showToast(`配对成功（${mbp.pairedCount}/${mbp.maxPaired}）！默认关闭 L3 高权，本一次性二维码已作废。`, 'success')
}

function createNewMobileSession() {
  const title = newSessionTitle.value.trim() || '移动端新建会话'
  const targetHost = getHost(newSessionHostId.value)
  if (!targetHost || targetHost.status !== 'online') {
    showToast('所选主机离线或异常，无法新建在线会话。', 'warning')
    return
  }
  // MOB-16: Non-L3 device opening default fullAccess bot MUST downgrade to requestEdit
  const downgraded = newSessionBotDefaultFull.value && !targetHost.deviceHighPrivilege
  const initialPerm: PermissionMode = newSessionBotDefaultFull.value
    ? downgraded
      ? 'requestEdit'
      : 'readOnly'
    : 'readOnly'

  const newId = `conv-new-${Date.now()}`
  store.conversations.unshift({
    id: newId,
    hostId: targetHost.id,
    botName: newSessionBotDefaultFull.value ? '重构攻坚助手（默认 fullAccess）' : '订单后端助手',
    botAvatarColor: newSessionBotDefaultFull.value ? '#DC2626' : '#3E6AE1',
    botInitials: newSessionBotDefaultFull.value ? '重' : '订',
    botDefaultPermission: newSessionBotDefaultFull.value ? 'fullAccess' : 'readOnly',
    isChannel: false,
    title,
    projectName: 'yss-order-service',
    hostKind: 'pi',
    hostVersion: '1.9.1',
    modelName: newSessionModel.value,
    permissionMode: initialPerm,
    fullAccessVerifiedByMobile: false,
    guiLevel: 'G0',
    roundStatus: 'idle',
    mobileDraft: '',
    messages: [
      {
        id: `sys-new-${Date.now()}`,
        role: 'system',
        text: downgraded
          ? `安全收敛生效（MOB-16）：本设备未获「${targetHost.alias}」L3 高权授信，目标助手默认 fullAccess 已强制降档为「先询问写入」，且未自动触发运行。`
          : `已在「${targetHost.alias}」新建会话（默认只读起步，绝不自动触发模型运行）。`,
        time: '刚刚',
      },
    ],
    queuedNotes: [],
    delegations: [],
    projection: {
      available: false,
      humanHandoff: false,
      frameIndex: 0,
      updatedAt: '—',
      surfaceLabel: '',
      sanitizedDomain: '',
      actionNote: '',
      clickCoord: { x: 50, y: 50 },
    },
    updatedAt: '刚刚',
  })
  store.showNewSessionSheet = false
  newSessionTitle.value = ''
  openConversation(newId)
  showToast(
    downgraded
      ? '非 L3 设备新建默认 fullAccess 助手会话已强制降档为「先询问」（AC-09 / MOB-16）。'
      : '已沿既有助手新开会话（默认只读，首条指令须手动发送）。',
    downgraded ? 'warning' : 'success',
  )
}

function submitNewSpecDelivery() {
  const targetHost = getHost(deliveryHostId.value)
  if (!targetHost) return
  if (!targetHost.supportsSpecDelivery) {
    showToast('所选主机非受支持的 darwin/arm64 平台，服务端硬拒发起 Spec 工程交付（AC-12）。', 'danger')
    return
  }
  if (targetHost.status !== 'online') {
    showToast('所选主机离线，无法发起 Spec 工程交付。', 'warning')
    return
  }
  if (!targetHost.deviceHighPrivilege) {
    showToast('新建发起 Spec 工程交付属于 L3 高权，本设备未获目标主机 L3 授信（MOB-18）。', 'danger')
    return
  }
  requestBiometric(
    'L3',
    targetHost.id,
    'L3 高权 · 新建发起 Spec 工程交付（单次强核验）',
    `确认在「${targetHost.alias}」上为《${deliverySpecTitle.value}》（工程：${deliveryProject.value}，${deliveryAcs.value.length} 项 AC）在独立 Git worktree 启动受控交付？`,
    'L3 新建 Spec 工程交付',
    () => {
      const newId = `conv-spec-${Date.now()}`
      store.conversations.unshift({
        id: newId,
        hostId: targetHost.id,
        botName: deliveryBotName.value,
        botAvatarColor: '#7C3AED',
        botInitials: '交',
        botDefaultPermission: 'requestEdit',
        isChannel: false,
        title: `${deliverySpecTitle.value}（移动端发起）`,
        projectName: deliveryProject.value,
        hostKind: 'pi',
        hostVersion: '1.9.1',
        modelName: 'claude-opus-4.5',
        permissionMode: 'requestEdit',
        fullAccessVerifiedByMobile: false,
        guiLevel: 'G0',
        roundStatus: 'running',
        mobileDraft: '',
        messages: [
          {
            id: `sys-deliv-${Date.now()}`,
            role: 'system',
            text: `已通过 L3 单次生物识别核验（deviceId: ${store.deviceId}），在「${targetHost.alias}」独立 worktree 启动 Spec 工程交付（正式逐 AC 验收签收仍留桌面）。`,
            time: '刚刚',
          },
        ],
        queuedNotes: [],
        delegations: [],
        specDelivery: {
          specTitle: deliverySpecTitle.value,
          frozenVersion: 'pending-freeze-r1',
          verifierPassed: false,
          acList: deliveryAcs.value.map((t, i) => ({
            id: `AC-0${i + 1}`,
            title: t,
            status: 'pending_desktop_signoff',
          })),
          frozenDiffs: [],
        },
        projection: {
          available: false,
          humanHandoff: false,
          frameIndex: 0,
          updatedAt: '—',
          surfaceLabel: '',
          sanitizedDomain: '',
          actionNote: '',
          clickCoord: { x: 50, y: 50 },
        },
        updatedAt: '刚刚',
      })
      store.showNewSpecDeliverySheet = false
      addAudit('L3', targetHost.alias, `新建发起 Spec 工程交付（${deliverySpecTitle.value}）`, '已通过单次生物识别并入队执行')
      openConversation(newId)
      showToast('已通过 L3 单次核验，Spec 工程交付任务已启动！', 'success')
    },
  )
}

function confirmDesktopRevoke() {
  const mbp = getHost('host-mbp')
  if (!mbp) return
  if (!store.deviceRevokedHostIds.includes(mbp.id)) {
    store.deviceRevokedHostIds.push(mbp.id)
  }
  delete store.l2WindowByHost[mbp.id]
  if (store.revokeStopRunning) {
    for (const c of store.conversations) {
      if (c.hostId === mbp.id && c.roundStatus === 'running') {
        emergencyStopConversation(c)
      }
    }
  }
  store.showRevokeSimDialog = false
  // B-05: Per-host isolated revoke! Never full-screen lock if other online hosts exist
  store.revokedBannerNotice = store.revokeStopRunning
    ? `你与「${mbp.alias}」的连接已被本机吊销，推送令牌与缓存已清除并同步急停在途轮次；其他在线主机仍可正常使用。`
    : `你与「${mbp.alias}」的连接已被本机吊销，推送令牌与缓存已清除（在途轮次留桌面继续跑）；其他在线主机不受影响。`
  if (activeHosts.value.length > 0 && activeConversation.value.hostId === mbp.id) {
    store.activeTab = 'inbox'
  }
  showToast('已按 hostId 隔离吊销 MacBook Pro · 9A4F，其他在线主机不受影响（B-05 / AC-04）。', 'danger')
}
</script>

<template>
  <!-- 1. Biometric Challenge Dialog -->
  <Dialog :open="store.biometric.open" @update:open="(v) => !v && cancelBiometric()">
    <DialogContent class="max-w-[340px] rounded-2xl p-5 bg-white border-[#E4E6EB]">
      <DialogHeader class="space-y-2 text-left">
        <div class="flex items-center gap-2">
          <div
            class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            :class="store.biometric.level === 'L3' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'"
          >
            <Fingerprint class="w-5 h-5" />
          </div>
          <div>
            <Badge
              variant="outline"
              class="text-[10px] mb-1"
              :class="store.biometric.level === 'L3' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-amber-50 text-amber-800 border-amber-200'"
            >
              {{ store.biometric.riskBadge }}
            </Badge>
            <DialogTitle class="text-[15px] text-[#171A20]">{{ store.biometric.title }}</DialogTitle>
          </div>
        </div>
        <DialogDescription class="text-[12px] text-[#62666C] leading-relaxed">
          {{ store.biometric.description }}
        </DialogDescription>
      </DialogHeader>

      <div class="rounded-xl bg-[#F5F5F6] border border-[#E4E6EB] p-3 text-[11px] text-[#25272B] space-y-1">
        <div class="flex justify-between">
          <span class="text-[#62666C]">审计设备标识</span>
          <span class="font-mono">{{ store.deviceId }}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-[#62666C]">核验策略</span>
          <span class="font-medium">
            {{ store.biometric.level === 'L3' ? '单次有效 · 禁复用 L2 窗与密码绕过' : '开启本机固定 10 分钟 L2 窗' }}
          </span>
        </div>
      </div>

      <DialogFooter class="grid grid-cols-2 gap-2 sm:space-x-0">
        <Button variant="outline" class="h-11 rounded-lg border-[#E4E6EB]" @click="cancelBiometric">
          取消核验
        </Button>
        <Button
          class="h-11 rounded-lg text-white gap-1.5"
          :class="store.biometric.level === 'L3' ? 'bg-[#DC2626] hover:bg-red-700' : 'bg-[#3E6AE1] hover:bg-[#335AC4]'"
          @click="completeBiometricSuccess"
        >
          <Fingerprint class="w-4 h-4" />
          <span>Face ID 通过</span>
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <!-- 2. Interrupt Confirmation AlertDialog -->
  <AlertDialog :open="store.showInterruptConfirm" @update:open="(v) => (store.showInterruptConfirm = v)">
    <AlertDialogContent class="max-w-[340px] rounded-2xl p-5 bg-white border-[#E4E6EB]">
      <AlertDialogHeader class="text-left">
        <AlertDialogTitle class="text-[15px] text-[#171A20] flex items-center gap-2">
          <AlertTriangle class="w-4 h-4 text-[#DC2626]" />
          确认两阶段中止当前轮并改向？
        </AlertDialogTitle>
        <AlertDialogDescription class="text-[12px] text-[#62666C] leading-relaxed space-y-2">
          <p>
            阶段 1 确认中止旧轮释放串行锁，阶段 2 沿原上下文开新轮（若阶段 2 失败将无损保留修订指令在输入框）。
          </p>
          <div class="rounded-lg bg-[#F5F5F6] border border-[#E4E6EB] p-2.5 text-[#171A20] text-[12px]">
            {{ store.pendingInterruptText }}
          </div>
          <p v-if="store.pendingInterruptDropQueueId" class="text-amber-800 text-[11px]">
            将同步自动撤回刚写入下轮队列的降级记录，确保此指令仅执行一次（AC-06）。
          </p>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter class="grid grid-cols-2 gap-2 sm:space-x-0">
        <AlertDialogCancel class="h-11 rounded-lg mt-0">继续原轮</AlertDialogCancel>
        <AlertDialogAction class="h-11 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white" @click="confirmInterruptAndRelaunch">
          中止并改向
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <!-- 3. Lightweight Checkpoint Screenshot Frame Projection Sheet (FR-07) -->
  <Sheet :open="store.showProjectionSheet" @update:open="(v) => (store.showProjectionSheet = v)">
    <SheetContent side="bottom" class="max-w-[420px] mx-auto rounded-t-2xl p-4 bg-white border-t border-[#E4E6EB] max-h-[82vh] overflow-y-auto">
      <SheetHeader class="text-left pb-2">
        <div class="flex items-center justify-between pr-6">
          <SheetTitle class="text-[15px] text-[#171A20] flex items-center gap-1.5">
            <Eye class="w-4 h-4 text-teal-700" />
            白名单检查点画面投影
          </SheetTitle>
          <Badge variant="outline" class="text-[10px] bg-teal-50 text-teal-800 border-teal-200">
            只观摩 · 不反控
          </Badge>
        </div>
        <SheetDescription class="text-[11px] text-[#62666C]">
          {{ conv.projection.surfaceLabel }} · 仅读既有白名单检查点（禁实时全屏抓取）
        </SheetDescription>
      </SheetHeader>

      <div v-if="conv.projection.humanHandoff" class="rounded-xl bg-[#1E222B] text-white p-6 text-center space-y-2.5 my-2">
        <EyeOff class="w-8 h-8 text-amber-400 mx-auto" />
        <div class="text-[14px] font-semibold">桌面正在人工敏感操作中，画面已自动隐藏</div>
        <p class="text-[11px] text-slate-300 leading-relaxed">
          检测到桌面切入人工接管态（human_handoff）。已瞬时销毁旧帧并取消在途拉图，保护密码与外域 SSO 隐私；完成登录后请在桌面本机点击继续。
        </p>
      </div>

      <div v-else class="space-y-2.5 my-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1 bg-[#F5F5F6] p-0.5 rounded-lg border border-[#E4E6EB]">
            <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px] rounded-md" :class="compareFrameMode === 'before' ? 'bg-white text-[#171A20] shadow-xs' : 'text-[#62666C]'" @click="compareFrameMode = 'before'">
              动作前帧
            </Button>
            <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px] rounded-md" :class="compareFrameMode === 'after' ? 'bg-white text-[#3E6AE1] shadow-xs' : 'text-[#62666C]'" @click="compareFrameMode = 'after'">
              检查点帧 #{{ conv.projection.frameIndex }}
            </Button>
          </div>
          <Button size="sm" variant="outline" class="h-8 px-2.5 text-[11px] border-[#E4E6EB] gap-1" @click="refreshProjectionFrame">
            <RefreshCw class="w-3.5 h-3.5" />
            拉取新检查点
          </Button>
        </div>

        <div class="rounded-xl border border-[#E4E6EB] overflow-hidden bg-[#F5F5F6]">
          <svg viewBox="0 0 360 220" class="w-full h-auto block" role="img" aria-label="桌面受控浏览器检查点截图预览">
            <rect width="360" height="220" fill="#F8FAFC" />
            <rect width="360" height="28" fill="#EEF0F4" />
            <circle cx="14" cy="14" r="4" fill="#EF4444" opacity="0.7" />
            <circle cx="28" cy="14" r="4" fill="#F59E0B" opacity="0.7" />
            <circle cx="42" cy="14" r="4" fill="#10B981" opacity="0.7" />
            <rect x="60" y="6" width="230" height="16" rx="4" fill="#FFFFFF" stroke="#E4E6EB" />
            <text x="68" y="17" font-size="8.5" fill="#62666C" font-family="monospace">http://127.0.0.1:5173/checkout</text>
            <rect x="18" y="42" width="324" height="162" rx="8" fill="#FFFFFF" stroke="#E4E6EB" />
            <text x="32" y="64" font-size="11" font-weight="600" fill="#171A20">订单结算确认 · #ORD-20261212</text>
            <rect x="32" y="76" width="180" height="10" rx="3" fill="#EEF0F4" />
            <rect x="32" y="94" width="240" height="10" rx="3" fill="#EEF0F4" />
            <rect x="32" y="114" width="296" height="32" rx="6" fill="#F5F7FF" stroke="#DBE4FF" />
            <text x="42" y="133" font-size="9" fill="#3E6AE1">已应用满减券 -¥30.00 · 应付总额 ¥198.00</text>
            <rect x="228" y="160" width="100" height="28" rx="6" fill="#3E6AE1" />
            <text x="242" y="178" font-size="9.5" fill="#FFFFFF" font-weight="600">核对并提交订单</text>
            <g v-if="compareFrameMode === 'after'">
              <rect x="18" y="28" width="324" height="176" fill="#171A20" opacity="0.18" />
              <rect x="64" y="66" width="232" height="104" rx="10" fill="#FFFFFF" stroke="#3E6AE1" stroke-width="1.2" />
              <text x="80" y="88" font-size="10.5" font-weight="600" fill="#171A20">优惠券互斥确认</text>
              <text x="80" y="106" font-size="8.5" fill="#62666C">满减券与新人折扣不可叠加，将自动保留最优抵扣。</text>
              <rect x="198" y="132" width="82" height="24" rx="5" fill="#3E6AE1" />
              <text x="218" y="147" font-size="9" fill="#FFFFFF">确认继续</text>
            </g>
            <circle cx="272" cy="172" r="11" fill="#DC2626" opacity="0.2" />
            <circle cx="272" cy="172" r="5" fill="#DC2626" />
          </svg>
        </div>

        <div class="rounded-lg bg-[#F8F9FB] border border-[#E4E6EB] p-2.5 text-[11px] text-[#25272B] space-y-1">
          <div class="flex items-center justify-between text-[#62666C]">
            <span>红标点位：({{ conv.projection.clickCoord.x }}%, {{ conv.projection.clickCoord.y }}%)</span>
            <span>采样：{{ conv.projection.updatedAt }}</span>
          </div>
          <p class="leading-relaxed">{{ conv.projection.actionNote }}</p>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2 pt-2">
        <Button
          variant="outline"
          class="h-10 rounded-lg border-[#E4E6EB] text-[12px]"
          @click="
            () => {
              conv.projection.humanHandoff = !conv.projection.humanHandoff
              showToast(conv.projection.humanHandoff ? '已模拟桌面进入人工接管态（旧帧已瞬时清空脱敏）。' : '已模拟桌面结束接管，恢复检查点帧投影。', 'info')
            }
          "
        >
          {{ conv.projection.humanHandoff ? '模拟结束接管' : '模拟桌面人工接管' }}
        </Button>
        <Button
          class="h-10 rounded-lg bg-[#3E6AE1] hover:bg-[#335AC4] text-white text-[12px] gap-1"
          @click="
            () => {
              store.showProjectionSheet = false
              store.guideMode = 'steer'
              conv.mobileDraft = '确认继续后截一张最终成功态回执'
            }
          "
        >
          <Sparkles class="w-3.5 h-3.5" />
          回指挥舱发 Steer
        </Button>
      </div>
    </SheetContent>
  </Sheet>

  <!-- 4. Delegation Tree Sheet -->
  <Sheet :open="store.showDelegationSheet" @update:open="(v) => (store.showDelegationSheet = v)">
    <SheetContent side="bottom" class="max-w-[420px] mx-auto rounded-t-2xl p-4 bg-white border-t border-[#E4E6EB] max-h-[80vh] overflow-y-auto">
      <SheetHeader class="text-left pb-2">
        <SheetTitle class="text-[15px] text-[#171A20] flex items-center gap-1.5">
          <GitBranch class="w-4 h-4 text-[#3E6AE1]" />
          跨 Bot 委派树监控与应急中止
        </SheetTitle>
        <SheetDescription class="text-[11px] text-[#62666C]">
          支持按单任务精细中止或 L0 批量熔断全部运行中子委派（含 stalled 态放行）。
        </SheetDescription>
      </SheetHeader>

      <div class="space-y-2.5 my-2">
        <div v-for="del in conv.delegations" :key="del.id" class="rounded-xl border border-[#E4E6EB] bg-[#F8F9FB] p-3 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="text-[13px] font-semibold text-[#171A20] truncate">{{ del.botName }}</span>
              <Badge variant="outline" class="text-[10px] h-4 px-1.5 bg-white border-[#E4E6EB]">{{ del.hostKind.toUpperCase() }}</Badge>
            </div>
            <Badge
              variant="outline"
              class="text-[10px]"
              :class="del.status === 'running' ? 'bg-blue-50 text-[#3E6AE1] border-blue-200' : del.status === 'completed' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'"
            >
              {{ del.status === 'running' ? `运行中 · ${del.duration}` : del.status === 'completed' ? `已完成 · ${del.duration}` : '已中止' }}
            </Badge>
          </div>
          <div class="text-[11px] text-[#62666C]">{{ del.role }}</div>
          <p class="text-[12px] text-[#25272B] leading-snug">{{ del.summary }}</p>
          <div v-if="del.status === 'running'" class="pt-1 flex justify-end">
            <Button size="sm" variant="outline" class="h-8 px-2.5 text-[11px] border-red-200 text-red-700 hover:bg-red-50 gap-1" @click="stopDelegation(del.id)">
              <OctagonX class="w-3.5 h-3.5" />
              中止此子任务
            </Button>
          </div>
        </div>
      </div>

      <Button variant="destructive" class="w-full h-11 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white text-[13px] mt-2" :disabled="!conv.delegations.some((d) => d.status === 'running')" @click="stopAllDelegations">
        中止全部运行中子委派
      </Button>
    </SheetContent>
  </Sheet>

  <!-- 5. File-Level Diff Sheet -->
  <Sheet :open="store.showDiffSheet" @update:open="(v) => (store.showDiffSheet = v)">
    <SheetContent side="bottom" class="max-w-[420px] mx-auto rounded-t-2xl p-4 bg-white border-t border-[#E4E6EB] max-h-[82vh] overflow-y-auto">
      <SheetHeader class="text-left pb-2">
        <SheetTitle class="text-[15px] text-[#171A20] flex items-center gap-1.5">
          <FileCode2 class="w-4 h-4 text-[#3E6AE1]" />
          文件级变更差异核对（{{ activeDiffFiles.length }} 文件）
        </SheetTitle>
        <SheetDescription class="text-[11px] text-[#62666C]">
          审批写入或核对冻结候选前按文件审阅增删行，支持横向滑动。
        </SheetDescription>
      </SheetHeader>

      <div class="space-y-3 my-2">
        <div v-for="file in activeDiffFiles" :key="file.path" class="rounded-xl border border-[#E4E6EB] overflow-hidden">
          <div class="bg-[#F5F5F6] px-3 py-2 border-b border-[#E4E6EB] flex items-center justify-between gap-2">
            <span class="font-mono text-[11px] font-medium text-[#171A20] truncate">{{ file.path }}</span>
            <span class="font-mono text-[11px] shrink-0">
              <span class="text-emerald-700">+{{ file.added }}</span>
              <span class="text-[#62666C] mx-0.5">/</span>
              <span class="text-red-600">-{{ file.removed }}</span>
            </span>
          </div>
          <div class="px-3 py-1.5 text-[11px] text-[#62666C] bg-white border-b border-[#E4E6EB]">{{ file.summary }}</div>
          <div class="bg-[#171A20] text-[#E5E7EB] p-2.5 font-mono text-[11px] overflow-x-auto leading-relaxed">
            <div
              v-for="(line, i) in file.hunk"
              :key="i"
              class="whitespace-pre px-1 rounded-xs"
              :class="line.startsWith('+') ? 'bg-emerald-950/80 text-emerald-300' : line.startsWith('-') ? 'bg-red-950/80 text-red-300' : 'text-slate-400'"
            >
              {{ line }}
            </div>
          </div>
        </div>
      </div>
    </SheetContent>
  </Sheet>

  <!-- 6. Session Model & Permission Sheet (Idle Lock + L3 fullAccess) -->
  <Sheet :open="store.showSessionSettingsSheet" @update:open="(v) => (store.showSessionSettingsSheet = v)">
    <SheetContent side="bottom" class="max-w-[420px] mx-auto rounded-t-2xl p-4 bg-white border-t border-[#E4E6EB]">
      <SheetHeader class="text-left pb-2">
        <SheetTitle class="text-[15px] text-[#171A20]">当前会话模型与权限档位</SheetTitle>
        <SheetDescription class="text-[11px] text-[#62666C]">
          仅会话空闲态可调整，且不可突破助手上限；切 L3 完全访问须单次强刷脸（MOB-16）。
        </SheetDescription>
      </SheetHeader>

      <div v-if="isConvLockedForSettings" class="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900 my-2 flex items-center gap-1.5">
        <Lock class="w-3.5 h-3.5 shrink-0" />
        <span>当前会话处于运行中/挂起态，模型与权限档位已锁定（FR-03.2）。请待本轮结束或中止后再调整。</span>
      </div>

      <div class="space-y-3 my-2">
        <div class="space-y-1.5">
          <Label class="text-[12px] text-[#171A20]">模型选择</Label>
          <div class="grid grid-cols-2 gap-2">
            <Button
              v-for="model in ['claude-sonnet-4.5', 'claude-opus-4.5', 'deepseek-reasoner', 'gpt-5.4']"
              :key="model"
              size="sm"
              variant="outline"
              :disabled="isConvLockedForSettings"
              class="h-10 text-[12px]"
              :class="conv.modelName === model ? 'bg-blue-50 border-[#3E6AE1] text-[#3E6AE1] font-semibold' : 'bg-white border-[#E4E6EB]'"
              @click="
                () => {
                  conv.modelName = model
                  showToast(`已切换会话模型为 ${model}`, 'success')
                }
              "
            >
              {{ model }}
            </Button>
          </div>
        </div>

        <div class="space-y-1.5">
          <Label class="text-[12px] text-[#171A20]">文件与执行权限档位</Label>
          <div class="space-y-1.5">
            <Button variant="outline" :disabled="isConvLockedForSettings" class="w-full h-11 justify-between px-3 text-[12px]" :class="conv.permissionMode === 'readOnly' ? 'bg-blue-50 border-[#3E6AE1]' : 'bg-white border-[#E4E6EB]'" @click="switchPermission('readOnly')">
              <span>L1 · 默认只读（仅分析与检索）</span>
              <CheckCircle2 v-if="conv.permissionMode === 'readOnly'" class="w-4 h-4 text-[#3E6AE1]" />
            </Button>
            <Button variant="outline" :disabled="isConvLockedForSettings" class="w-full h-11 justify-between px-3 text-[12px]" :class="conv.permissionMode === 'requestEdit' ? 'bg-amber-50 border-amber-400' : 'bg-white border-[#E4E6EB]'" @click="switchPermission('requestEdit')">
              <span>L2 · 先询问写入（本轮确认范围审批）</span>
              <CheckCircle2 v-if="conv.permissionMode === 'requestEdit'" class="w-4 h-4 text-amber-700" />
            </Button>
            <Button variant="outline" :disabled="isConvLockedForSettings" class="w-full h-11 justify-between px-3 text-[12px]" :class="conv.permissionMode === 'fullAccess' ? 'bg-red-50 border-red-400 text-red-800' : 'bg-white border-red-200 text-red-700'" @click="switchPermission('fullAccess')">
              <span class="inline-flex items-center gap-1.5">
                <ShieldAlert class="w-4 h-4" />
                L3 · 完全访问（fullAccess · 单次刷脸）
              </span>
              <Badge v-if="!host?.deviceHighPrivilege" variant="outline" class="text-[10px] border-red-200 text-red-600">未授高权</Badge>
              <CheckCircle2 v-else-if="conv.permissionMode === 'fullAccess'" class="w-4 h-4 text-red-700" />
            </Button>
          </div>
        </div>
      </div>
    </SheetContent>
  </Sheet>

  <!-- 7. New Session Sheet (Existing Bot + Non-L3 Downgrade Demo, MOB-13 / MOB-16) -->
  <Sheet :open="store.showNewSessionSheet" @update:open="(v) => (store.showNewSessionSheet = v)">
    <SheetContent side="bottom" class="max-w-[420px] mx-auto rounded-t-2xl p-4 bg-white border-t border-[#E4E6EB]">
      <SheetHeader class="text-left pb-2">
        <SheetTitle class="text-[15px] text-[#171A20]">在既有助手下新开会话</SheetTitle>
        <SheetDescription class="text-[11px] text-[#62666C]">
          非 L3 设备在默认 fullAccess 助手下新开会话将强制降档为「先询问」；新建/删除 Bot 请回桌面。
        </SheetDescription>
      </SheetHeader>
      <div class="space-y-3 my-2">
        <div class="space-y-1.5">
          <Label class="text-[12px]">选择目标在线主机</Label>
          <div class="grid grid-cols-2 gap-2">
            <Button
              v-for="h in activeHosts.filter((x) => x.status === 'online')"
              :key="h.id"
              size="sm"
              variant="outline"
              class="h-10 text-[11px]"
              :class="newSessionHostId === h.id ? 'bg-blue-50 border-[#3E6AE1] text-[#3E6AE1]' : 'bg-white border-[#E4E6EB]'"
              @click="newSessionHostId = h.id"
            >
              <Monitor class="w-3.5 h-3.5 mr-1 shrink-0" />
              <span class="truncate">{{ h.alias }}</span>
            </Button>
          </div>
        </div>
        <div class="space-y-1.5">
          <Label class="text-[12px]">选择既有助手</Label>
          <div class="grid grid-cols-2 gap-2">
            <Button size="sm" variant="outline" class="h-10 text-[11px]" :class="newSessionBotDefaultFull ? 'bg-red-50 border-red-300 text-red-800' : 'bg-white border-[#E4E6EB]'" @click="newSessionBotDefaultFull = true">
              重构攻坚（默认 fullAccess）
            </Button>
            <Button size="sm" variant="outline" class="h-10 text-[11px]" :class="!newSessionBotDefaultFull ? 'bg-blue-50 border-[#3E6AE1] text-[#3E6AE1]' : 'bg-white border-[#E4E6EB]'" @click="newSessionBotDefaultFull = false">
              订单后端（默认只读）
            </Button>
          </div>
        </div>
        <div class="space-y-1.5">
          <Label class="text-[12px]">会话主题</Label>
          <Input v-model="newSessionTitle" placeholder="例如：排查支付回调幂等边界…" class="h-11 text-[16px]" />
        </div>
        <Button class="w-full h-11 bg-[#3E6AE1] hover:bg-[#335AC4] text-white" @click="createNewMobileSession">
          创建新会话（绝不自动运行）
        </Button>
      </div>
    </SheetContent>
  </Sheet>

  <!-- 8. L3 New Spec Engineering Delivery Sheet (MOB-18 · AC-12) -->
  <Sheet :open="store.showNewSpecDeliverySheet" @update:open="(v) => (store.showNewSpecDeliverySheet = v)">
    <SheetContent side="bottom" class="max-w-[420px] mx-auto rounded-t-2xl p-4 bg-white border-t border-[#E4E6EB] max-h-[85vh] overflow-y-auto">
      <SheetHeader class="text-left pb-2">
        <div class="flex items-center justify-between pr-6">
          <SheetTitle class="text-[15px] text-[#171A20] flex items-center gap-1.5">
            <Layers class="w-4 h-4 text-purple-700" />
            新建发起 Spec 工程交付
          </SheetTitle>
          <Badge variant="outline" class="bg-red-50 text-red-700 border-red-200 text-[10px]">
            L3 单次强刷脸
          </Badge>
        </div>
        <SheetDescription class="text-[11px] text-[#62666C]">
          仅受支持的 macOS ARM64 主机与已授信 L3 设备可发起；正式逐 AC 人工验收签收仍留桌面（MOB-18）。
        </SheetDescription>
      </SheetHeader>

      <div class="space-y-3 my-2">
        <div class="space-y-1.5">
          <Label class="text-[12px]">目标执行主机（强制校验 darwin/arm64）</Label>
          <div class="space-y-1.5">
            <Button
              v-for="h in activeHosts"
              :key="h.id"
              variant="outline"
              class="w-full h-11 justify-between px-3 text-[12px]"
              :class="
                deliveryHostId === h.id
                  ? h.supportsSpecDelivery
                    ? 'bg-purple-50 border-purple-400 text-purple-950'
                    : 'bg-red-50 border-red-300 text-red-800'
                  : 'bg-white border-[#E4E6EB]'
              "
              @click="deliveryHostId = h.id"
            >
              <span class="truncate">{{ h.alias }}</span>
              <Badge
                variant="outline"
                class="text-[10px] shrink-0"
                :class="h.supportsSpecDelivery ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-300'"
              >
                {{ h.supportsSpecDelivery ? 'macOS ARM64 · 支持' : '非 ARM64 · 硬拒' }}
              </Badge>
            </Button>
          </div>
        </div>

        <div class="rounded-xl bg-[#F8F9FB] border border-[#E4E6EB] p-3 space-y-1.5 text-[12px]">
          <div class="flex justify-between">
            <span class="text-[#62666C]">已采用业务 Spec</span>
            <span class="font-medium text-[#171A20]">{{ deliverySpecTitle }}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-[#62666C]">目标工程 & 实现助手</span>
            <span class="font-medium text-[#171A20]">{{ deliveryProject }} · {{ deliveryBotName }}</span>
          </div>
          <div class="text-[11px] text-[#62666C] pt-1">
            覆盖验收项：{{ deliveryAcs.join('、') }}
          </div>
        </div>

        <Button
          class="w-full h-11 bg-[#DC2626] hover:bg-red-700 text-white text-[13px] gap-1.5"
          @click="submitNewSpecDelivery"
        >
          <Fingerprint class="w-4 h-4" />
          <span>单次刷脸发起 Spec 工程交付（L3）</span>
        </Button>
      </div>
    </SheetContent>
  </Sheet>

  <!-- 9. 120s QR Pairing Dialog -->
  <Dialog :open="store.showPairingDialog" @update:open="(v) => (store.showPairingDialog = v)">
    <DialogContent class="max-w-[350px] rounded-2xl p-5 bg-white border-[#E4E6EB]">
      <DialogHeader class="text-left">
        <DialogTitle class="text-[15px] text-[#171A20] flex items-center gap-1.5">
          <QrCode class="w-4 h-4 text-[#3E6AE1]" />
          扫码配对主机（120s 一次性码）
        </DialogTitle>
        <DialogDescription class="text-[12px] text-[#62666C]">
          配对码仅可由目标主机本机管理面（桌面设置页或无头 daemon 本机 CLI）生成，单机上限 5 台，默认关闭 L3。
        </DialogDescription>
      </DialogHeader>

      <div class="rounded-xl bg-[#F5F5F6] border border-[#E4E6EB] p-4 flex flex-col items-center gap-2.5">
        <div class="w-32 h-32 rounded-xl bg-white border-2 border-[#171A20] p-2.5 flex items-center justify-center">
          <QrCode class="w-full h-full text-[#171A20]" />
        </div>
        <div class="text-[11px] text-[#62666C] text-center">
          目标主机：MacBook Pro · 9A4F · 当前 <strong class="text-[#171A20]">{{ getHost('host-mbp')?.pairedCount }}/5</strong> 台
        </div>
        <div class="flex items-center gap-3 text-[11px]">
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <Checkbox :model-value="qrExpiredSim" @update:model-value="(v) => (qrExpiredSim = Boolean(v))" />
            <span>模拟超过 120s 过期</span>
          </label>
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <Checkbox :model-value="qrUsedSim" @update:model-value="(v) => (qrUsedSim = Boolean(v))" />
            <span>模拟已被扫过</span>
          </label>
        </div>
      </div>

      <DialogFooter class="grid grid-cols-2 gap-2 sm:space-x-0">
        <Button
          variant="outline"
          class="h-10"
          @click="
            () => {
              qrExpiredSim = false
              qrUsedSim = false
              showToast('已模拟本机管理面重新生成新 120s 一次性码（旧码已自动作废）。', 'info')
            }
          "
        >
          重生成新码
        </Button>
        <Button class="h-10 bg-[#3E6AE1] hover:bg-[#335AC4] text-white" @click="simulateScanPairing">
          模拟扫码配对
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <!-- 10. Desktop-Side Isolated Revoke Simulation Dialog (B-05 / AC-04) -->
  <Dialog :open="store.showRevokeSimDialog" @update:open="(v) => (store.showRevokeSimDialog = v)">
    <DialogContent class="max-w-[360px] rounded-2xl p-5 bg-white border-[#E4E6EB]">
      <DialogHeader class="text-left">
        <DialogTitle class="text-[15px] text-[#171A20] flex items-center gap-1.5">
          <ShieldAlert class="w-4 h-4 text-[#DC2626]" />
          模拟主机本机动作 · 按主机隔离吊销设备
        </DialogTitle>
        <DialogDescription class="text-[12px] text-[#62666C] leading-relaxed">
          确认在「MacBook Pro · 9A4F」本机吊销「{{ store.deviceName }}」？将踢断该机隧道、清该机缓存与推送令牌，<strong>不影响办公室 MacBook Pro · 3C8E 等其他在线主机</strong>。
        </DialogDescription>
      </DialogHeader>

      <div class="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2 text-[12px] text-amber-950">
        <div class="font-medium">检测到该设备发起的在途轮次（订单后端助手 · 运行中）</div>
        <label class="flex items-start gap-2 cursor-pointer text-[12px]">
          <Checkbox
            :model-value="store.revokeStopRunning"
            class="mt-0.5"
            @update:model-value="(v) => (store.revokeStopRunning = Boolean(v))"
          />
          <span>同步急停该设备发起的全部在途轮次（默认不勾选，保留在桌面继续跑完）</span>
        </label>
      </div>

      <DialogFooter class="grid grid-cols-2 gap-2 sm:space-x-0">
        <Button variant="outline" class="h-10" @click="store.showRevokeSimDialog = false">取消</Button>
        <Button variant="destructive" class="h-10 bg-[#DC2626] hover:bg-red-700 text-white" @click="confirmDesktopRevoke">
          立即隔离吊销
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
