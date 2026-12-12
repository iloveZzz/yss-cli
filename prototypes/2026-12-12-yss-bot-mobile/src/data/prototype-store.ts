import { computed, reactive } from 'vue'

export type TabKey = 'inbox' | 'bots' | 'chat' | 'hosts'
export type HostRouteMode = 'relay_e2ee' | 'lan_tailscale'
export type HostRuntimeKind = 'desktop_tray' | 'headless_daemon'
export type HostStatus = 'online' | 'reconnecting' | 'offline' | 'fingerprint_mismatch'
export type RuntimeHostKind = 'pi' | 'dsh'
export type PermissionMode = 'readOnly' | 'requestEdit' | 'fullAccess'
export type GuideMode = 'steer' | 'queue' | 'interrupt'
export type RoundStatus = 'idle' | 'running' | 'waitingInput' | 'suspended' | 'stopped' | 'completed'

export interface HostNode {
  id: string
  name: string
  alias: string
  shortFingerprint: string
  runtimeKind: HostRuntimeKind
  status: HostStatus
  lastHeartbeat: string
  routeMode: HostRouteMode
  fingerprint: string
  pairedCount: number
  maxPaired: number
  supportsSpecDelivery: boolean
  deviceHighPrivilege: boolean
  desktopWindowHiddenToTray: boolean
  stalled: boolean
  pushChannels: {
    apns: boolean
    wecomBridge: boolean
    feishuBridge: boolean
    fcm: boolean
  }
}

export interface DiffFile {
  path: string
  added: number
  removed: number
  summary: string
  hunk: string[]
}

export interface ApprovalCard {
  id: string
  requestId: string
  level: 'L1' | 'L2' | 'L3'
  kind: 'askQuestion' | 'requestWrite' | 'requestGui' | 'mandateSuspended' | 'mandateScopeUpgrade' | 'l1DraftPromote'
  title: string
  summary: string
  targetPaths?: string[]
  commandSummary?: string
  diffFiles?: DiffFile[]
  options?: string[]
  status: 'pending' | 'approved' | 'rejected' | 'resolved_by_other'
  resolvedBy?: string
  resolvedNote?: string
  oppositeConflictWarning?: string
  createdAt: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  time: string
  thinking?: string
  toolSteps?: Array<{ name: string; status: 'done' | 'running' | 'blocked'; detail: string; duration: string }>
  steerBadge?: {
    mode: 'steer' | 'steer_degraded_queue' | 'queue' | 'interrupt'
    status: 'delivered' | 'pending_read' | 'unconsumed_returned' | 'queued'
    deviceName: string
    requestId: string
    linkedQueueNoteId?: string
  }
  diffFiles?: DiffFile[]
}

export interface QueuedNoteItem {
  id: string
  text: string
  createdAt: string
  source: 'mobile' | 'desktop'
  degradedFromSteer?: boolean
}

export interface DelegationNode {
  id: string
  botName: string
  role: string
  hostKind: RuntimeHostKind
  status: 'running' | 'completed' | 'stopped'
  duration: string
  summary: string
}

export interface SpecAcProgress {
  id: string
  title: string
  status: 'verified' | 'pending_desktop_signoff'
}

export interface ProjectionState {
  available: boolean
  humanHandoff: boolean
  frameIndex: number
  updatedAt: string
  surfaceLabel: string
  sanitizedDomain: string
  actionNote: string
  clickCoord: { x: number; y: number }
}

export interface ConversationItem {
  id: string
  hostId: string
  botName: string
  botAvatarColor: string
  botInitials: string
  botDefaultPermission: PermissionMode
  isChannel: boolean
  channelMention?: string
  title: string
  projectName: string
  hostKind: RuntimeHostKind
  hostVersion: string
  modelName: string
  permissionMode: PermissionMode
  fullAccessVerifiedByMobile: boolean
  guiLevel: 'G0' | 'G1' | 'G2' | 'G3'
  roundStatus: RoundStatus
  desktopDraftPreview?: string
  mobileDraft: string
  unconsumedSteerNotice?: string
  partialInterruptNotice?: string
  messages: ChatMessage[]
  queuedNotes: QueuedNoteItem[]
  approval?: ApprovalCard
  l1DraftCard?: {
    id: string
    title: string
    summary: string
    verifierCommand: string
    status: 'draft' | 'promoted' | 'ignored'
  }
  delegations: DelegationNode[]
  specDelivery?: {
    specTitle: string
    frozenVersion: string
    verifierPassed: boolean
    acList: SpecAcProgress[]
    frozenDiffs: DiffFile[]
  }
  projection: ProjectionState
  updatedAt: string
}

export interface AuditEntry {
  id: string
  time: string
  deviceId: string
  deviceName: string
  hostName: string
  level: 'L0' | 'L1' | 'L2' | 'L3'
  action: string
  result: string
}

export interface PushBanner {
  id: string
  channel: 'iOS APNs' | '企业微信脱敏提醒桥' | '飞书脱敏提醒桥'
  title: string
  body: string
  hostId: string
  conversationId: string
  time: string
}

export interface ScenarioMeta {
  key: string
  title: string
  shortLabel: string
  acRef: string
  description: string
}

export const SCENARIOS: ScenarioMeta[] = [
  {
    key: 'inbox-overview',
    title: '多主机聚合总览与重名消歧',
    shortLabel: '1. 聚合总览',
    acRef: 'AC-01 · AC-02',
    description: '两台同名 MacBook Pro 附短指纹消歧与离线构建机聚合；验证主机筛选与点击直达原卡。',
  },
  {
    key: 'pi-steer-live',
    title: 'Pi 1.9.1 三态引导、语音与部分成功',
    shortLabel: '2. Pi 三态引导',
    acRef: 'AC-05 · AC-07 · AC-08',
    description: '默认 steer 原生直通、queue 入队编辑撤回、interrupt 两阶段部分成功保草稿、按住说话与急停前置退回未读 steer。',
  },
  {
    key: 'dsh-steer-degrade',
    title: 'DSH 宿主 steer 降级与去重改向',
    shortLabel: '3. DSH 降级',
    acRef: 'AC-06',
    description: '向运行中 DSH 0.2.2-rc.5 会话发 steer 自动降级入队，点「改用中止并改向」同步撤回降级排队项防重复执行。',
  },
  {
    key: 'privilege-guard',
    title: 'L2 单机提权窗 vs L3 单次核验与并发反差',
    shortLabel: '4. 高权护栏',
    acRef: 'AC-09 · AC-10 · AC-11 · AC-19',
    description: '验证非 L3 新开降档、单机固定 10 分钟 L2 窗、L3 强单次刷脸、桌面批准 vs 手机拒绝相反结论警示及 stalled 态。',
  },
  {
    key: 'projection-handoff',
    title: '轻量检查点画面投影与瞬时接管脱敏',
    shortLabel: '5. 画面投影',
    acRef: 'AC-13',
    description: '仅拉取白名单检查点帧与红标点位，一键模拟桌面人工接管瞬时清空旧帧切换纯色脱敏占位。',
  },
  {
    key: 'delivery-delegation',
    title: 'L3 新建 Spec 交付、L1-Draft 与委派中止',
    shortLabel: '6. 交付与委派',
    acRef: 'AC-12 · AC-18',
    description: '体验 Tab 2 新建 Spec 工程交付（含 Linux 非 ARM64 拦截）、L1-Draft 签发 Mandate（L3）、挂起处置与委派中止。',
  },
  {
    key: 'offline-draft-sync',
    title: '断网分治（手机无网/主机离线）与草稿隔离',
    shortLabel: '7. 断网与草稿',
    acRef: 'AC-15',
    description: '区分手机断网与单主机离线、验证桌面草稿不阻塞手机发单、主机离线本地草稿重连后须手动确认发送。',
  },
  {
    key: 'pairing-push-revoke',
    title: '本机配对、零明文推送、指纹阻断与隔离吊销',
    shortLabel: '8. 配对与吊销',
    acRef: 'AC-03 · AC-04 · AC-14',
    description: '演练 120s 扫码与 5 台上限、零明文推送、指纹突变 Fail-Closed 阻断、按 hostId 隔离吊销不断他机及主动解绑。',
  },
  {
    key: 'desktop-tray-keepalive',
    title: '桌面关窗隐藏托盘保活（含内置浏览器）',
    shortLabel: '9. 关窗保活',
    acRef: 'AC-01 · MOB-17',
    description: '演示桌面主窗关闭转为隐藏托盘保活，常规与内置受控浏览器轮次在手机端持续在线不断联。',
  },
]

function createInitialHosts(): HostNode[] {
  return [
    {
      id: 'host-mbp',
      name: 'MacBook Pro (M4 Pro)',
      alias: 'MacBook Pro · 9A4F',
      shortFingerprint: '9A4F',
      runtimeKind: 'desktop_tray',
      status: 'online',
      lastHeartbeat: '刚刚',
      routeMode: 'relay_e2ee',
      fingerprint: 'X25519 · 9A4F · E21C · 77B0 · 4D31',
      pairedCount: 4,
      maxPaired: 5,
      supportsSpecDelivery: true,
      deviceHighPrivilege: true,
      desktopWindowHiddenToTray: false,
      stalled: false,
      pushChannels: { apns: true, wecomBridge: true, feishuBridge: false, fcm: false },
    },
    {
      id: 'host-mini',
      name: 'MacBook Pro (办公室常驻)',
      alias: 'MacBook Pro · 3C8E',
      shortFingerprint: '3C8E',
      runtimeKind: 'headless_daemon',
      status: 'online',
      lastHeartbeat: '3 秒前',
      routeMode: 'lan_tailscale',
      fingerprint: 'X25519 · 3C8E · 109A · D5F2 · 88E4',
      pairedCount: 2,
      maxPaired: 5,
      supportsSpecDelivery: true,
      deviceHighPrivilege: true,
      desktopWindowHiddenToTray: false,
      stalled: false,
      pushChannels: { apns: true, wecomBridge: false, feishuBridge: true, fcm: false },
    },
    {
      id: 'host-linux',
      name: '内网研发构建机 (Linux)',
      alias: '内网构建机 · 7B12',
      shortFingerprint: '7B12',
      runtimeKind: 'headless_daemon',
      status: 'offline',
      lastHeartbeat: '18:20',
      routeMode: 'relay_e2ee',
      fingerprint: 'X25519 · 7B12 · 44CA · 19E0 · 5F02',
      pairedCount: 1,
      maxPaired: 5,
      supportsSpecDelivery: false,
      deviceHighPrivilege: false,
      desktopWindowHiddenToTray: false,
      stalled: false,
      pushChannels: { apns: false, wecomBridge: true, feishuBridge: false, fcm: false },
    },
  ]
}

function createInitialConversations(): ConversationItem[] {
  return [
    {
      id: 'conv-pi-order',
      hostId: 'host-mbp',
      botName: '订单后端助手',
      botAvatarColor: '#3E6AE1',
      botInitials: '订',
      botDefaultPermission: 'fullAccess',
      isChannel: false,
      title: '库存扣减幂等修复与边界单测',
      projectName: 'yss-order-service',
      hostKind: 'pi',
      hostVersion: '1.9.1',
      modelName: 'claude-sonnet-4.5',
      permissionMode: 'requestEdit',
      fullAccessVerifiedByMobile: false,
      guiLevel: 'G0',
      roundStatus: 'running',
      desktopDraftPreview: '顺便把超时释放锁的告警阈值改成…',
      mobileDraft: '',
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: '排查并发下单导致库存扣减重复扣的问题，定位根因后补写防重放与库存不足边界单测。',
          time: '20:41',
        },
        {
          id: 'm2',
          role: 'assistant',
          time: '20:42',
          thinking: '已读取 OrderInventoryService.java 与 DeductStockCmdHandler.java，发现重试路径未校验 requestId 唯一索引且扣减 SQL 缺少 stock >= qty 条件。正在准备补丁并等待本轮范围写入审批。',
          toolSteps: [
            { name: 'read · OrderInventoryService.java', status: 'done', detail: '定位重复扣减分支 L118-L162', duration: '0.4s' },
            { name: 'read · StockDeductionTest.java', status: 'done', detail: '核对既有单测基线', duration: '0.3s' },
            { name: 'edit · 申请本轮已确认范围写入（2 文件）', status: 'running', detail: '等待 L2 生物识别审批与 TOCTOU 复核', duration: '进行中' },
          ],
          text: '已定位并发重复扣减根因：`tryDeduct()` 在重试时未按 `requestId` 查幂等表，且更新语句未校验剩余库存下限。已准备好修改方案，正等待你的本轮文件写入审批；你也可以直接发送 `steer` 补充约束。',
          diffFiles: [
            {
              path: 'src/main/java/com/yss/order/OrderInventoryService.java',
              added: 14,
              removed: 3,
              summary: '增加 requestId 幂等键校验与 stock >= :qty 原子防超卖条件',
              hunk: [
                '@@ -122,7 +122,18 @@ public class OrderInventoryService {',
                '-   inventoryRepo.decrease(skuId, qty);',
                '+   if (receiptRepo.existsByRequestId(cmd.requestId())) {',
                '+     return receiptRepo.findOutcome(cmd.requestId());',
                '+   }',
                '+   int updated = inventoryRepo.decreaseIfEnough(skuId, qty);',
                '+   if (updated == 0) throw new StockInsufficientException(skuId);',
              ],
            },
            {
              path: 'src/test/java/com/yss/order/StockDeductionTest.java',
              added: 28,
              removed: 0,
              summary: '新增并发重放幂等与库存临界值单测',
              hunk: [
                '@@ -45,0 +46,12 @@ class StockDeductionTest {',
                '+   @Test void shouldRejectWhenStockInsufficient() {',
                '+     assertThrows(StockInsufficientException.class, () -> svc.deduct("SKU-1", 99));',
                '+   }',
              ],
            },
          ],
        },
      ],
      queuedNotes: [
        {
          id: 'qn-1',
          text: '本轮改完后跑一遍 ./mvnw test -Dtest=StockDeductionTest 验证结果',
          createdAt: '20:43',
          source: 'mobile',
        },
      ],
      approval: {
        id: 'apr-write-1',
        requestId: 'req-write-9901',
        level: 'L2',
        kind: 'requestWrite',
        title: '本轮已确认范围文件写入审批（先询问模式）',
        summary: '订单后端助手申请在本轮确认范围内写入 yss-order-service 中的 2 个 Java 文件（执行前服务端自动复核 Git 检出基线）。',
        targetPaths: [
          'src/main/java/com/yss/order/OrderInventoryService.java',
          'src/test/java/com/yss/order/StockDeductionTest.java',
        ],
        diffFiles: [
          {
            path: 'src/main/java/com/yss/order/OrderInventoryService.java',
            added: 14,
            removed: 3,
            summary: '增加 requestId 幂等键校验与原子扣减防超卖',
            hunk: [
              '@@ -122,7 +122,18 @@ public class OrderInventoryService {',
              '-   inventoryRepo.decrease(skuId, qty);',
              '+   if (receiptRepo.existsByRequestId(cmd.requestId())) {',
              '+     return receiptRepo.findOutcome(cmd.requestId());',
              '+   }',
              '+   int updated = inventoryRepo.decreaseIfEnough(skuId, qty);',
              '+   if (updated == 0) throw new StockInsufficientException(skuId);',
            ],
          },
          {
            path: 'src/test/java/com/yss/order/StockDeductionTest.java',
            added: 28,
            removed: 0,
            summary: '补充并发幂等与库存不足边界单测',
            hunk: [
              '@@ -45,0 +46,10 @@ class StockDeductionTest {',
              '+   @Test void shouldKeepIdempotentOnDuplicateRequestId() {',
              '+     var first = svc.deduct(cmd); var second = svc.deduct(cmd);',
              '+     assertEquals(first.receiptId(), second.receiptId());',
              '+   }',
            ],
          },
        ],
        status: 'pending',
        createdAt: '20:43',
      },
      delegations: [],
      projection: {
        available: false,
        humanHandoff: false,
        frameIndex: 0,
        updatedAt: '—',
        surfaceLabel: '未启用画面投影',
        sanitizedDomain: '',
        actionNote: '',
        clickCoord: { x: 50, y: 50 },
      },
      updatedAt: '刚刚',
    },
    {
      id: 'conv-dsh-ui',
      hostId: 'host-mbp',
      botName: '前端验收助手',
      botAvatarColor: '#0F766E',
      botInitials: '验',
      botDefaultPermission: 'requestEdit',
      isChannel: false,
      title: '结算页弹窗回归验收（内置受控浏览器）',
      projectName: 'yss-admin-web',
      hostKind: 'dsh',
      hostVersion: '0.2.2-rc.5',
      modelName: 'deepseek-reasoner',
      permissionMode: 'requestEdit',
      fullAccessVerifiedByMobile: false,
      guiLevel: 'G3',
      roundStatus: 'running',
      mobileDraft: '',
      messages: [
        {
          id: 'd1',
          role: 'user',
          text: '打开本地结算预览页，核对优惠券冲突提示弹窗与焦点回归，并验证原生打印对话框。',
          time: '20:36',
        },
        {
          id: 'd2',
          role: 'assistant',
          time: '20:38',
          thinking: '通过桌面内置受控浏览器完成白名单预览页检查点采样，表单校验提示正常；下一步需要切前台验证本地原生打印预览窗口，已发起 L3 GUI 审批请求。',
          toolSteps: [
            { name: 'cua_browser_prepare · 内置浏览器（持久化档案）', status: 'done', detail: '绑定 http://127.0.0.1:5173', duration: '0.8s' },
            { name: 'cua_browser_click · 「核对并提交订单」', status: 'done', detail: '捕获白名单检查点帧 #2', duration: '0.5s' },
            { name: 'cua_request_gui_approval · 申请切前台观测', status: 'running', detail: '等待 L3 单次生物识别审批', duration: '进行中' },
          ],
          text: '已完成结算页弹窗语义树与点击红标核验（可点顶栏「画面预览」仅拉取既有白名单检查点帧）。下一步需切前台核对系统打印预览，已发起 L3 审批。',
        },
      ],
      queuedNotes: [],
      approval: {
        id: 'apr-gui-3',
        requestId: 'req-gui-7721',
        level: 'L3',
        kind: 'requestGui',
        title: 'L3 桌面高权审批 · 本机切前台 GUI 操控（G3）',
        summary: '前端验收助手申请将桌面「Print Preview」窗口置前执行一次布局截图核验（须主机本机授信设备 + 强制单次生物识别 + TOCTOU 复核）。',
        commandSummary: '目标应用：内置受控浏览器 / Print Sheet · 仅执行 1 次前景观测与截屏',
        status: 'pending',
        createdAt: '20:39',
      },
      delegations: [],
      projection: {
        available: true,
        humanHandoff: false,
        frameIndex: 2,
        updatedAt: '20:39:12',
        surfaceLabel: '内置浏览器（持久化档案）· 结算验收页',
        sanitizedDomain: 'http://127.0.0.1:5173/checkout',
        actionNote: '动作后检查点：已点击「核对并提交订单」，弹出优惠券互斥确认弹层',
        clickCoord: { x: 74, y: 78 },
      },
      updatedAt: '1 分钟前',
    },
    {
      id: 'conv-mini-mandate',
      hostId: 'host-mini',
      botName: 'Spec 交付编排器',
      botAvatarColor: '#7C3AED',
      botInitials: '交',
      botDefaultPermission: 'requestEdit',
      isChannel: true,
      channelMention: '@账务后端助手',
      title: '账单分期 Spec 工程交付（Mandate #M-204）',
      projectName: 'yss-billing-core',
      hostKind: 'pi',
      hostVersion: '1.9.1',
      modelName: 'claude-opus-4.5',
      permissionMode: 'requestEdit',
      fullAccessVerifiedByMobile: false,
      guiLevel: 'G0',
      roundStatus: 'suspended',
      mobileDraft: '',
      messages: [
        {
          id: 'b1',
          role: 'user',
          text: '按《账单分期规则 Spec v3》在独立 worktree 执行实现与受控验证，并发委派前端与单测助手核对契约。',
          time: '19:50',
        },
        {
          id: 'b2',
          role: 'assistant',
          time: '20:25',
          thinking: '核心分期计算与 14 条单测均已在 Seatbelt 验证器通过；发现历史逾期账单重算存在业务待答边界，同时 CI 分诊生成 1 条待签发 L1-Draft。',
          toolSteps: [
            { name: 'run_verifier · ./mvnw test (Seatbelt 断网)', status: 'done', detail: '14/14 通过 · 零副作用残留', duration: '38s' },
            { name: 'delegate_to_bot · 3 个跨 Bot 子任务', status: 'running', detail: '1 已完成 / 2 运行中', duration: '进行中' },
            { name: 'mandate_suspend · 纯业务边界挂起', status: 'blocked', detail: '等待 L2 业务挂起恢复', duration: '挂起中' },
          ],
          text: '主工程冻结快照已生成且受控验证通过。目前有 1 项 Mandate 纯业务挂起（L2 可恢复）与 1 条待签发 `L1-Draft`（签发转正 Mandate 须 L3 单次强刷脸）。',
        },
      ],
      queuedNotes: [],
      approval: {
        id: 'apr-mandate-2',
        requestId: 'req-mandate-204',
        level: 'L2',
        kind: 'mandateSuspended',
        title: 'Mandate 纯业务挂起恢复（L2 · 不扩路径不加预算）',
        summary: '账单分期 Spec 交付在验证阶段遇到纯业务边界待答：是否排除「已结清历史账单」？确认后按原白名单与预算继续推进。',
        options: ['仅重算未结清账单，排除历史已结清（推荐）', '仅导出历史已结清影响清单供人工复核'],
        status: 'pending',
        createdAt: '20:26',
      },
      l1DraftCard: {
        id: 'l1d-88',
        title: 'L1-Draft · 补齐逾期罚息舍入边界修复草案',
        summary: '来自 MR CI 只读分诊建议：拟修改 RoundingPolicy.java（1 文件）并必跑 ./mvnw test -Dtest=RoundingPolicyTest。',
        verifierCommand: './mvnw test -Dtest=RoundingPolicyTest',
        status: 'draft',
      },
      delegations: [
        {
          id: 'del-1',
          botName: '契约审查助手',
          role: 'OpenAPI 兼容性只读核对',
          hostKind: 'pi',
          status: 'completed',
          duration: '18s',
          summary: '核对 3 个账单分期接口，无破坏性字段变更。',
        },
        {
          id: 'del-2',
          botName: '前端适配助手',
          role: '分期明细表格字段联动检查',
          hostKind: 'pi',
          status: 'running',
          duration: '42s',
          summary: '正在对照冻结 Diff 核查前端列映射与金额格式化…',
        },
        {
          id: 'del-3',
          botName: '性能压测助手',
          role: '批量分期 SQL 慢查询扫描',
          hostKind: 'dsh',
          status: 'running',
          duration: '29s',
          summary: '正在检查索引覆盖与分页游标上限…',
        },
      ],
      specDelivery: {
        specTitle: '账单分期规则 Spec v3',
        frozenVersion: 'freeze-20261212-r2',
        verifierPassed: true,
        acList: [
          { id: 'AC-01', title: '未结清账单按期数等额拆分且尾差归首期', status: 'verified' },
          { id: 'AC-02', title: '重复提交同 requestId 保持幂等不重算', status: 'verified' },
          { id: 'AC-03', title: '逾期冻结账单禁止直接触发分期重算', status: 'pending_desktop_signoff' },
        ],
        frozenDiffs: [
          {
            path: 'billing-domain/src/InstallmentPlanner.java',
            added: 64,
            removed: 8,
            summary: '等额拆分与尾差归首期核心算法',
            hunk: [
              '@@ -31,4 +31,14 @@ public List<Installment> split(Money total, int periods) {',
              '+   Money base = total.divideFloor(periods);',
              '+   Money remainder = total.subtract(base.multiply(periods));',
              '+   // 尾差归首期，确保总和逐分一致',
            ],
          },
          {
            path: 'billing-app/src/InstallmentMandateService.java',
            added: 22,
            removed: 2,
            summary: '校验账单未结清状态与幂等回执',
            hunk: [
              '@@ -78,2 +78,9 @@ public PlanReceipt apply(ApplyInstallmentCmd cmd) {',
              '+   if (bill.isSettled()) throw new BusinessRuleException("SETTLED_BILL_EXCLUDED");',
            ],
          },
        ],
      },
      projection: {
        available: false,
        humanHandoff: false,
        frameIndex: 0,
        updatedAt: '—',
        surfaceLabel: '纯后端工作区',
        sanitizedDomain: '',
        actionNote: '',
        clickCoord: { x: 50, y: 50 },
      },
      updatedAt: '15 分钟前',
    },
    {
      id: 'conv-mbp-fullaccess',
      hostId: 'host-mbp',
      botName: '重构攻坚助手',
      botAvatarColor: '#DC2626',
      botInitials: '重',
      botDefaultPermission: 'fullAccess',
      isChannel: false,
      title: '存量 fullAccess 会话 · 批量迁移日志门面',
      projectName: 'yss-order-service',
      hostKind: 'pi',
      hostVersion: '1.9.1',
      modelName: 'claude-opus-4.5',
      permissionMode: 'fullAccess',
      fullAccessVerifiedByMobile: false,
      guiLevel: 'G0',
      roundStatus: 'idle',
      mobileDraft: '继续迁移剩余 3 个模块的 Slf4j 门面调用',
      messages: [
        {
          id: 'fa1',
          role: 'system',
          text: '此存量会话由桌面端置为 L3「完全访问（fullAccess）」。非 L3 移动设备禁止发单；已授信 L3 主手机首次接手须先做 1 次单次生物识别（MOB-16）。',
          time: '20:15',
        },
        {
          id: 'fa2',
          role: 'assistant',
          text: '已完成订单与支付模块日志门面迁移（6/9），等待下一步指示。',
          time: '20:18',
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
      updatedAt: '25 分钟前',
    },
    {
      id: 'conv-linux-offline',
      hostId: 'host-linux',
      botName: '构建巡检助手',
      botAvatarColor: '#475569',
      botInitials: '巡',
      botDefaultPermission: 'readOnly',
      isChannel: false,
      title: 'CI 镜像缓存体积异常排查',
      projectName: 'infra-ci-runner',
      hostKind: 'pi',
      hostVersion: '1.9.1',
      modelName: 'deepseek-chat',
      permissionMode: 'readOnly',
      fullAccessVerifiedByMobile: false,
      guiLevel: 'G0',
      roundStatus: 'completed',
      mobileDraft: '明天上班前帮我统计近 7 天占空间最大的 5 个 Rust target 缓存目录',
      messages: [
        {
          id: 'l1',
          role: 'user',
          text: '检查内网构建机磁盘使用率，输出只读分析报告。',
          time: '18:05',
        },
        {
          id: 'l2',
          role: 'assistant',
          time: '18:14',
          text: '只读巡检完成：`/var/lib/buildkit` 占用 68.4 GB，建议定期清理超过 14 天的构建层缓存。本轮已结束。',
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
      updatedAt: '18:20',
    },
  ]
}

export interface BiometricChallenge {
  open: boolean
  level: 'L2' | 'L3'
  hostId: string
  title: string
  description: string
  riskBadge: string
  onConfirm: (() => void) | null
}

export const store = reactive({
  activeScenario: 'inbox-overview',
  unknownHashError: '' as string,
  activeTab: 'inbox' as TabKey,
  selectedHostFilter: 'all' as string,
  activeConversationId: 'conv-pi-order',
  deviceId: 'dev-iphone16pro-01',
  deviceName: '朱道明的 iPhone 16 Pro',
  clientOffline: false,
  appLocked: false,
  deviceRevokedHostIds: [] as string[],
  revokedBannerNotice: '' as string,
  l2WindowByHost: {} as Record<string, number>,
  guideMode: 'steer' as GuideMode,
  showProjectionSheet: false,
  showDelegationSheet: false,
  showDiffSheet: false,
  showSessionSettingsSheet: false,
  showNewSessionSheet: false,
  showNewSpecDeliverySheet: false,
  showPairingDialog: false,
  showInterruptConfirm: false,
  pendingInterruptText: '',
  pendingInterruptDropQueueId: '' as string,
  simulateInterruptPhase2Fail: false,
  showRevokeSimDialog: false,
  revokeStopRunning: false,
  toastMessage: '' as string,
  toastTone: 'info' as 'info' | 'success' | 'warning' | 'danger',
  activePushBanner: null as PushBanner | null,
  hosts: createInitialHosts(),
  conversations: createInitialConversations(),
  auditLogs: [
    {
      id: 'aud-1',
      time: '20:41',
      deviceId: 'dev-iphone16pro-01',
      deviceName: 'iPhone 16 Pro',
      hostName: 'MacBook Pro · 9A4F',
      level: 'L1',
      action: '发起只读排查轮次（订单后端助手）',
      result: '已受理 · req-round-8821',
    },
  ] as AuditEntry[],
  biometric: {
    open: false,
    level: 'L2',
    hostId: 'host-mbp',
    title: '',
    description: '',
    riskBadge: '',
    onConfirm: null,
  } as BiometricChallenge,
})

let toastTimer: ReturnType<typeof setTimeout> | null = null
let l2Timer: ReturnType<typeof setInterval> | null = null

function ensureL2Ticker() {
  if (l2Timer) return
  l2Timer = setInterval(() => {
    let anyActive = false
    for (const hostId of Object.keys(store.l2WindowByHost)) {
      if ((store.l2WindowByHost[hostId] ?? 0) > 0) {
        store.l2WindowByHost[hostId] -= 1
        anyActive = true
      }
    }
    if (!anyActive && l2Timer) {
      clearInterval(l2Timer)
      l2Timer = null
    }
  }, 1000)
}

export function getHostL2Remaining(hostId: string): number {
  return store.l2WindowByHost[hostId] ?? 0
}

export const anyActiveL2Host = computed(() => {
  for (const h of store.hosts) {
    const sec = store.l2WindowByHost[h.id] ?? 0
    if (sec > 0) return { host: h, sec }
  }
  return null
})

export function showToast(msg: string, tone: 'info' | 'success' | 'warning' | 'danger' = 'info') {
  store.toastMessage = msg
  store.toastTone = tone
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    store.toastMessage = ''
  }, 4200)
}

export function startL2WindowForHost(hostId: string) {
  // Fixed 10m window per host (no sliding extension)
  if ((store.l2WindowByHost[hostId] ?? 0) === 0) {
    store.l2WindowByHost[hostId] = 600
    ensureL2Ticker()
  }
}

export function lockAllL2Windows(silent = false) {
  store.l2WindowByHost = {}
  if (l2Timer) {
    clearInterval(l2Timer)
    l2Timer = null
  }
  if (!silent) {
    showToast('已立即上锁，全部主机的 L2 生物识别提权窗已即时清零失效。', 'info')
  }
}

export function lockHostL2Window(hostId: string) {
  delete store.l2WindowByHost[hostId]
  showToast('已立即上锁该主机的 L2 提权窗。', 'info')
}

export function addAudit(level: AuditEntry['level'], hostName: string, action: string, result: string) {
  const now = new Date()
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  store.auditLogs.unshift({
    id: `aud-${Date.now()}`,
    time,
    deviceId: store.deviceId,
    deviceName: 'iPhone 16 Pro',
    hostName,
    level,
    action,
    result,
  })
}

export function getHost(hostId: string): HostNode | undefined {
  return store.hosts.find((h) => h.id === hostId)
}

export const activeHosts = computed(() =>
  store.hosts.filter((h) => !store.deviceRevokedHostIds.includes(h.id)),
)

export const activeConversation = computed(
  () => store.conversations.find((c) => c.id === store.activeConversationId) ?? store.conversations[0],
)

export const activeHost = computed(() => getHost(activeConversation.value.hostId))

export const attentionCount = computed(() =>
  store.conversations.filter((c) => {
    if (store.deviceRevokedHostIds.includes(c.hostId)) return false
    return c.approval?.status === 'pending' || c.l1DraftCard?.status === 'draft'
  }).length,
)

export function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function requestBiometric(
  level: 'L2' | 'L3',
  hostId: string,
  title: string,
  description: string,
  riskBadge: string,
  onConfirm: () => void,
) {
  if (level === 'L2' && getHostL2Remaining(hostId) > 0) {
    onConfirm()
    return
  }
  store.biometric = {
    open: true,
    level,
    hostId,
    title,
    description,
    riskBadge,
    onConfirm,
  }
}

export function completeBiometricSuccess() {
  const cb = store.biometric.onConfirm
  const level = store.biometric.level
  const hostId = store.biometric.hostId
  store.biometric.open = false
  store.biometric.onConfirm = null

  // End-point re-check of L3 privilege before committing (M-01)
  if (level === 'L3') {
    const h = getHost(hostId)
    if (!h?.deviceHighPrivilege) {
      showToast('执行终态复核拦截：该主机本机已取消本设备的 L3 授信（隧道与 L0–L2 连接保持不断）。', 'danger')
      return
    }
  }
  if (level === 'L2') {
    startL2WindowForHost(hostId)
  }
  cb?.()
}

export function cancelBiometric() {
  store.biometric.open = false
  store.biometric.onConfirm = null
  showToast('已取消生物识别核验，高危动作未执行，原状态保持不变。', 'warning')
}

export function openConversation(convId: string) {
  store.activeConversationId = convId
  store.activeTab = 'chat'
}

export function lockAppNow() {
  store.appLocked = true
  lockAllL2Windows(true)
}

export function sendMobileInstruction(conv: ConversationItem, forcedMode?: GuideMode) {
  const host = getHost(conv.hostId)
  if (!host) return
  if (store.clientOffline) {
    showToast('当前手机无网络连接（client_offline），内容已保存在手机本地草稿。', 'warning')
    return
  }
  if (store.deviceRevokedHostIds.includes(host.id)) {
    showToast('本设备已被该主机吊销，无法发送指令。', 'danger')
    return
  }
  if (host.status === 'fingerprint_mismatch') {
    showToast('该主机公钥指纹发生突变，连接已 Fail-Closed 阻断，请重新扫码配对。', 'danger')
    return
  }
  if (host.status === 'offline') {
    showToast('目标主机当前离线，内容已存为手机本地草稿，重连后请手动确认发送。', 'warning')
    return
  }
  if (host.stalled) {
    showToast('目标主机处于停滞态（stalled），拒绝新派发与 interrupt，仅放行 L0 急停。', 'danger')
    return
  }

  const text = conv.mobileDraft.trim()
  if (!text) return

  // MOB-16: Guard fullAccess conversations for non-L3 or unverified L3 first takeover
  if (conv.permissionMode === 'fullAccess') {
    if (!host.deviceHighPrivilege) {
      showToast('本设备未获 L3 高权授信，禁止向 fullAccess 会话发单；请先降档为「先询问」或去本机开启高权（MOB-16）。', 'danger')
      return
    }
    if (!conv.fullAccessVerifiedByMobile) {
      requestBiometric(
        'L3',
        host.id,
        'L3 高权 · 首次接手存量 fullAccess 会话核验',
        `此会话当前生效权限为完全访问（fullAccess）。首次由本主手机接手续发须完成 1 次单次生物识别，通过后同会话后续轮次可直接续发（MOB-16）。`,
        'L3 首次接手 fullAccess（单次核验）',
        () => {
          conv.fullAccessVerifiedByMobile = true
          sendMobileInstruction(conv, forcedMode)
        },
      )
      return
    }
  }

  const mode = forcedMode ?? store.guideMode
  const nowStr = '刚刚'
  const reqId = `req-${Math.floor(1000 + Math.random() * 9000)}`

  // Suspended / waitingInput / human_handoff guard (B-06)
  if (conv.roundStatus === 'waitingInput' || conv.roundStatus === 'suspended' || conv.projection.humanHandoff) {
    if (mode === 'steer') {
      showToast('当前处于挂起/审批/人工接管态，禁止发送 steer，请先办理卡片或点击急停。', 'warning')
      return
    }
    if (conv.projection.humanHandoff && mode === 'interrupt') {
      showToast('桌面处于人工接管敏感登录态，禁止 interrupt，仅留显式急停或放弃接管。', 'warning')
      return
    }
  }

  if (conv.roundStatus === 'idle' || conv.roundStatus === 'completed' || conv.roundStatus === 'stopped') {
    conv.messages.push({
      id: `u-${Date.now()}`,
      role: 'user',
      text,
      time: nowStr,
    })
    conv.roundStatus = 'running'
    conv.mobileDraft = ''
    conv.unconsumedSteerNotice = undefined
    conv.partialInterruptNotice = undefined
    addAudit('L1', host.alias, `发起新轮次（${conv.botName}）`, `已受理 · ${reqId}`)
    showToast(
      conv.desktopDraftPreview
        ? '已直接发出新轮次（与桌面未发草稿隔离，互不冲突）。'
        : '已向主机发起新轮次，开始流式输出。',
      'success',
    )
    setTimeout(() => {
      if (conv.roundStatus === 'running') {
        conv.messages.push({
          id: `a-${Date.now()}`,
          role: 'assistant',
          time: '刚刚',
          text: `已收到移动端新指令（\`${reqId}\`），正在本机工作区受控执行中，你可以随时发 \`steer\` 纠偏或急停。`,
        })
      }
    }, 600)
    return
  }

  // Running state: 3-mode guidance
  if (mode === 'steer') {
    // Channel @otherBot guard (B-06)
    if (conv.isChannel && /@[^\s]+/.test(text) && !text.includes(conv.channelMention ?? '')) {
      showToast('频道运行中 steer 不可中途切换接手助手，请改用 queue 或 interrupt（FR-04.3）。', 'warning')
      return
    }
    if (conv.hostKind === 'pi' && !conv.specDelivery) {
      conv.messages.push({
        id: `s-${Date.now()}`,
        role: 'user',
        text,
        time: nowStr,
        steerBadge: {
          mode: 'steer',
          status: 'pending_read',
          deviceName: 'iPhone 16 Pro',
          requestId: reqId,
        },
      })
      conv.mobileDraft = ''
      conv.unconsumedSteerNotice = undefined
      addAudit('L1', host.alias, `轮中注入 steer（${conv.botName}）`, `Pi 1.9.1 原生受理 · ${reqId}`)
      showToast('已落库审计并经 Pi 1.9.1 原生 RPC 注入 steer（未消费前可测试急停前置退回草稿）。', 'success')
    } else {
      if (conv.queuedNotes.length >= 5) {
        showToast('下轮补充队列已满 5 条，无法降级入队，已保留你的输入框原文（E-04）。', 'danger')
        return
      }
      const qId = `qn-${Date.now()}`
      conv.queuedNotes.push({
        id: qId,
        text,
        createdAt: nowStr,
        source: 'mobile',
        degradedFromSteer: true,
      })
      conv.messages.push({
        id: `sd-${Date.now()}`,
        role: 'user',
        text,
        time: nowStr,
        steerBadge: {
          mode: 'steer_degraded_queue',
          status: 'queued',
          deviceName: 'iPhone 16 Pro',
          requestId: reqId,
          linkedQueueNoteId: qId,
        },
      })
      conv.mobileDraft = ''
      const reason = conv.specDelivery ? 'Mandate 自驱周期按红线走持久化下轮队列' : 'DSH 0.2.2-rc.5 暂不支持轮中注入'
      addAudit('L1', host.alias, `steer 自动降级入 queue（${conv.botName}）`, `${reason} · ${reqId}`)
      showToast(`${reason}，已自动转入下轮排队。`, 'warning')
    }
    return
  }

  if (mode === 'queue') {
    if (conv.queuedNotes.length >= 5) {
      showToast('单个会话下轮补充队列最多保留 5 条，请先清理既有项。', 'warning')
      return
    }
    conv.queuedNotes.push({
      id: `qn-${Date.now()}`,
      text,
      createdAt: nowStr,
      source: 'mobile',
    })
    conv.mobileDraft = ''
    addAudit('L1', host.alias, `写入持久化下轮队列（${conv.botName}）`, `已入队 · ${reqId}`)
    showToast('已写入持久化下轮补充队列，本轮结束后转为待确认（自动续跑强制只读）。', 'success')
    return
  }

  if (mode === 'interrupt') {
    store.pendingInterruptText = text
    store.pendingInterruptDropQueueId = ''
    store.showInterruptConfirm = true
  }
}

export function confirmInterruptAndRelaunch() {
  const conv = activeConversation.value
  const host = activeHost.value
  const text = store.pendingInterruptText.trim()
  const dropQueueId = store.pendingInterruptDropQueueId
  store.showInterruptConfirm = false
  store.pendingInterruptText = ''
  store.pendingInterruptDropQueueId = ''
  if (!text || !host) return

  if (host.stalled) {
    showToast('主机已进入停滞态（stalled），前置整体拒收 interrupt，未半途中止原轮次（E-13）。', 'danger')
    return
  }

  // Auto-dedupe: withdraw the degraded queue item if invoked from degraded banner (M-02 / AC-06)
  if (dropQueueId) {
    conv.queuedNotes = conv.queuedNotes.filter((n) => n.id !== dropQueueId)
  }

  // Phase 1: Stop current round cleanly & return any unconsumed steer
  recoverUnconsumedSteers(conv, false)

  // Optional simulated Phase 2 failure to demonstrate partial success recovery (B-06 / E-06)
  if (store.simulateInterruptPhase2Fail) {
    conv.roundStatus = 'stopped'
    conv.mobileDraft = conv.mobileDraft ? `${text}\n${conv.mobileDraft}` : text
    conv.partialInterruptNotice =
      '原轮次已安全中止（阶段 1 成功），但新轮次发起失败（模拟检出基线冲突）；修订指令已无损保留在输入框。'
    conv.messages.push({
      id: `sys-int-part-${Date.now()}`,
      role: 'system',
      text: 'Interrupt 部分成功：原轮已中止释放会话锁，新轮因检出变更未派发，新指令已退回手机输入框。',
      time: '刚刚',
    })
    addAudit('L1', host.alias, `interrupt 部分成功（${conv.botName}）`, '旧轮已停 · 新轮派发失败 · 指令已保草稿')
    showToast('Interrupt 部分成功：旧轮已停，新轮失败，新指令已无损保留在输入框（E-06）。', 'warning')
    return
  }

  conv.messages.push({
    id: `sys-int-${Date.now()}`,
    role: 'system',
    text: dropQueueId
      ? '已自动撤回降级排队项防重复执行，中止上一轮并以修订指令开启新一轮。'
      : '已中止上一在途轮次（原有未消费队列留存不混入），并沿同会话上下文重启新一轮。',
    time: '刚刚',
  })
  conv.messages.push({
    id: `u-int-${Date.now()}`,
    role: 'user',
    text,
    time: '刚刚',
    steerBadge: {
      mode: 'interrupt',
      status: 'delivered',
      deviceName: 'iPhone 16 Pro',
      requestId: `req-int-${Math.floor(1000 + Math.random() * 9000)}`,
    },
  })
  conv.mobileDraft = ''
  conv.partialInterruptNotice = undefined
  conv.roundStatus = 'running'
  addAudit('L1', host.alias, `执行 interrupt 中止并改向（${conv.botName}）`, '原轮已中止，新轮运行中')
  showToast('已中止原轮次并以修订指令开启新一轮。', 'success')
}

export function recoverUnconsumedSteers(conv: ConversationItem, prependToDraft = true): boolean {
  const pendingSteers = conv.messages.filter(
    (m) => m.steerBadge?.mode === 'steer' && m.steerBadge.status === 'pending_read',
  )
  if (pendingSteers.length === 0) return false
  const recoveredTexts: string[] = []
  for (const m of pendingSteers) {
    if (m.steerBadge) m.steerBadge.status = 'unconsumed_returned'
    recoveredTexts.push(m.text)
  }
  if (prependToDraft) {
    const joined = recoveredTexts.join('\n')
    // Prepend with newline so newly typed draft text is NEVER overwritten (M-02 / E-05)
    conv.mobileDraft = conv.mobileDraft.trim() ? `${joined}\n${conv.mobileDraft}` : joined
    conv.unconsumedSteerNotice =
      '上一轮已结束/中止，未送达的引导指令已前置退回输入框（保留你原有草稿），可修改后重新发送。'
  }
  return true
}

export function emergencyStopConversation(conv: ConversationItem) {
  const host = getHost(conv.hostId)
  if (!host) return
  if (store.clientOffline || host.status === 'offline') {
    showToast('当前离线，无法送达急停指令。', 'warning')
    return
  }
  const recovered = recoverUnconsumedSteers(conv, true)
  conv.roundStatus = 'stopped'
  conv.messages.push({
    id: `sys-stop-${Date.now()}`,
    role: 'system',
    text: host.stalled
      ? '主机处于停滞态（stalled），应急急停通道仍已放行：当前轮次已紧急中止。'
      : '已由移动端执行 L0 紧急中止。',
    time: '刚刚',
  })
  addAudit('L0', host.alias, `应急中止轮次（${conv.botName}）`, recovered ? '已中止 · 未消费 steer 已前置退回草稿' : '已中止')
  showToast(
    recovered ? '轮次已中止；未消费的 steer 指令已前置退回输入框（未覆盖原有草稿）。' : '已立即中止当前运行轮次。',
    'warning',
  )
}

export function simulateDesktopPreemptApproval() {
  const conv = store.conversations.find((c) => c.id === 'conv-pi-order')
  if (!conv?.approval || conv.approval.status !== 'pending') {
    showToast('订单后端助手当前无待审批项（可点击重置场景再次演练）。', 'info')
    return
  }
  conv.approval.status = 'resolved_by_other'
  conv.approval.resolvedBy = '桌面端工作台（MacBook Pro · 9A4F）'
  conv.approval.resolvedNote = '桌面端于 0.3 秒前率先批准，移动端幂等同步为只读终态，未发生二次写入。'
  showToast('已模拟桌面端抢先批准（如再演练相反结论拒绝反差，可重置后使用「相反结论并发」）。', 'info')
}

export function simulateOppositeConflict() {
  const conv = store.conversations.find((c) => c.id === 'conv-pi-order')
  if (!conv?.approval) return
  openConversation(conv.id)
  conv.approval.status = 'resolved_by_other'
  conv.approval.resolvedBy = '桌面端工作台（MacBook Pro · 9A4F）'
  conv.approval.oppositeConflictWarning =
    '你的拒绝未生效：该写入审批已由桌面端于 0.4 秒前先行批准并进入执行，请核对当前进展或点击顶栏急停。'
  showToast('反差冲突警示：你的拒绝未生效，该审批已由桌面端先行批准（E-09 / AC-11）。', 'danger')
}

export function triggerZeroKnowledgePush(channel: PushBanner['channel']) {
  lockAppNow()
  store.activePushBanner = {
    id: `push-${Date.now()}`,
    channel,
    title: channel === 'iOS APNs' ? 'YSS Bot · MacBook Pro · 9A4F' : 'YSS Bot 脱敏待办提醒',
    body: '有 1 项待处理审批（本轮写入审批）· 点击安全解锁查看详情',
    hostId: 'host-mbp',
    conversationId: 'conv-pi-order',
    time: '刚刚',
  }
}

export function unpairHostFromMobile(hostId: string) {
  const h = getHost(hostId)
  if (!h) return
  if (!store.deviceRevokedHostIds.includes(hostId)) {
    store.deviceRevokedHostIds.push(hostId)
  }
  delete store.l2WindowByHost[hostId]
  if (h.status === 'online') {
    h.pairedCount = Math.max(0, h.pairedCount - 1)
    showToast(`已主动解绑「${h.alias}」：已通知主机释放 5 台配额、清推送令牌并清除本地缓存。`, 'success')
  } else {
    showToast(`已清除离线主机「${h.alias}」本地缓存与私钥；主机端占位配额请回本机清理（FR-02.4）。`, 'warning')
  }
  if (activeConversation.value.hostId === hostId && activeHosts.value.length > 0) {
    store.activeTab = 'inbox'
  }
}

export function resetPrototypeData() {
  store.hosts = createInitialHosts()
  store.conversations = createInitialConversations()
  store.deviceRevokedHostIds = []
  store.revokedBannerNotice = ''
  store.clientOffline = false
  store.appLocked = false
  store.selectedHostFilter = 'all'
  store.guideMode = 'steer'
  store.simulateInterruptPhase2Fail = false
  store.showProjectionSheet = false
  store.showDelegationSheet = false
  store.showDiffSheet = false
  store.showSessionSettingsSheet = false
  store.showNewSessionSheet = false
  store.showNewSpecDeliverySheet = false
  store.showPairingDialog = false
  store.showInterruptConfirm = false
  store.activePushBanner = null
  lockAllL2Windows(true)
  store.auditLogs = [
    {
      id: 'aud-1',
      time: '20:41',
      deviceId: 'dev-iphone16pro-01',
      deviceName: 'iPhone 16 Pro',
      hostName: 'MacBook Pro · 9A4F',
      level: 'L1',
      action: '发起只读排查轮次（订单后端助手）',
      result: '已受理 · req-round-8821',
    },
  ]
}

export function applyScenario(key: string) {
  const found = SCENARIOS.find((s) => s.key === key)
  if (!found) {
    store.unknownHashError = key
    return
  }
  store.unknownHashError = ''
  store.activeScenario = key
  resetPrototypeData()

  if (key === 'inbox-overview') {
    store.activeTab = 'inbox'
    store.selectedHostFilter = 'all'
  } else if (key === 'pi-steer-live') {
    store.activeConversationId = 'conv-pi-order'
    store.activeTab = 'chat'
    store.guideMode = 'steer'
    activeConversation.value.mobileDraft = '先别改数据库表结构，只补应用层幂等表检查和并发单测'
  } else if (key === 'dsh-steer-degrade') {
    store.activeConversationId = 'conv-dsh-ui'
    store.activeTab = 'chat'
    store.guideMode = 'steer'
    activeConversation.value.mobileDraft = '顺便检查移动端窄屏断点下的弹窗按钮是否换行'
  } else if (key === 'privilege-guard') {
    store.activeConversationId = 'conv-pi-order'
    store.activeTab = 'chat'
  } else if (key === 'projection-handoff') {
    store.activeConversationId = 'conv-dsh-ui'
    store.activeTab = 'chat'
    store.showProjectionSheet = true
  } else if (key === 'delivery-delegation') {
    store.activeConversationId = 'conv-mini-mandate'
    store.activeTab = 'chat'
  } else if (key === 'offline-draft-sync') {
    store.activeConversationId = 'conv-linux-offline'
    store.activeTab = 'chat'
  } else if (key === 'pairing-push-revoke') {
    store.activeTab = 'hosts'
  } else if (key === 'desktop-tray-keepalive') {
    const mbp = getHost('host-mbp')
    if (mbp) mbp.desktopWindowHiddenToTray = true
    store.activeConversationId = 'conv-dsh-ui'
    store.activeTab = 'chat'
    showToast('已模拟桌面主窗关闭隐藏至托盘：常规与内置受控浏览器轮次均保活不断联（MOB-17）。', 'success')
  }
}
