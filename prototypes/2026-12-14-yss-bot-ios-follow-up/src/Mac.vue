<script setup lang="ts">
import { Button } from './components/ui/button'
import {
  PanelLeft,
  ChevronRight,
  ChevronLeft,
  Check,
  Clock3,
  ArrowUpRight,
  FileSearch,
  Smartphone,
  Bell,
  Settings2,
  Inbox,
  ArrowRight,
  ShieldCheck,
  RefreshCcw,
  ClipboardCheck,
  Paperclip,
  CheckCircle2,
  TriangleAlert,
  MessageSquareText,
} from '@lucide/vue'
import {
  s,
  brand,
  dev,
  qa,
  audit,
  review,
  self,
  hasNote,
  viewNote,
  phase,
  reply,
  finish,
  evidence,
  sendAlert,
  allowTest,
  gateway,
  selectProvider,
  pushText,
  test,
  revoke,
  stale,
  choices,
} from './demo'
</script>
<template>
  <section class="mac" aria-label="Mac 工作台">
    <header class="win row">
      <div class="lights"><i /><i /><i /></div>
      <PanelLeft /><ChevronLeft /><ChevronRight />
      <span>{{ s.desk === 'settings' ? '本机设置' : 'Bot 工作区' }}</span><ChevronRight /><b>{{
        s.desk === 'settings' ? '移动设备' : '客户管理'
      }}</b>
      <span class="spacer" /><span class="online-dot" />办公室 Mac
    </header>
    <div class="desk">
      <aside>
        <div class="who row"><img :src="brand" alt="" />YSS Bot</div>
        <Button
          variant="ghost"
          class="sideitem"
          :aria-pressed="s.desk === 'review'"
          @click="s.desk = 'review'"
          ><Inbox />个人续办<span class="spacer" /><b v-if="hasNote && !s.mark?.checked" class="badge"
            >1</b
          ></Button
        >
        <h4>最近话题</h4>
        <Button variant="ghost" class="sideitem" :aria-pressed="s.desk === 'work'" @click="s.desk = 'work'"
          ><img :src="qa" alt="" />导出功能验证</Button
        >
        <Button variant="ghost" class="sideitem" :aria-pressed="s.desk === 'other'" @click="s.desk = 'other'"
          ><img :src="dev" alt="" />联系人去重</Button
        >
        <Button variant="ghost" class="sideitem" :aria-pressed="s.desk === 'sync'" @click="s.desk = 'sync'"
          ><img :src="audit" alt="" />截图核对</Button
        >
        <span class="spacer" />
        <Button
          variant="ghost"
          class="sideitem"
          :aria-pressed="s.desk === 'settings'"
          @click="s.desk = 'settings'"
          ><Settings2 />移动设备</Button
        >
        <div class="person row"><img :src="self" alt="" />本机用户</div>
      </aside>
      <article class="desktop" :key="s.desk">
        <template v-if="s.desk === 'settings'">
          <h2>移动设备</h2>
          <p class="muted">办公室 Mac · 8F2A　加密连接正常</p>
          <h3>手机通知</h3>
          <div class="segment">
            <Button
              variant="ghost"
              v-for="(g, i) in gateway"
              :key="g"
              :aria-pressed="s.provider === i"
              @click="selectProvider(i)"
              >{{ g }}</Button
            >
          </div>
          <p class="muted">
            {{
              [
                '手机可在前台同步。',
                '仅在隔离环境测试。手机须主动订阅。',
                '使用企业已配置网关。手机须重新订阅。',
              ][s.provider]
            }}
          </p>
          <div class="box stack">
            <div class="row">
              <Smartphone /><b>iPhone A</b><span class="spacer" /><span class="muted">{{
                s.revoked ? '已撤销' : '普通权限'
              }}</span>
            </div>
            <div class="kv">
              <span>系统通知</span>{{ s.revoked ? '不可用' : s.permit ? '允许' : '未允许' }}
            </div>
            <div class="kv">
              <span>设备注册</span>{{ s.revoked ? '已移除' : s.registered ? '已注册' : '等待注册' }}
            </div>
            <div class="kv"><span>主机绑定</span>{{ s.subscribed ? '已订阅' : '未订阅' }}</div>
            <p :class="allowTest ? 'good' : 'warn'" role="status">{{ pushText }}</p>
            <div class="actions">
              <Button class="primary" :disabled="!allowTest || s.test === 1" @click="test"
                ><Bell />定向测试 A</Button
              >
              <Button
                v-if="s.test === 1"
                class="soft"
                @click="() => { s.test = 2; sendAlert('test') }"
                >模拟 Apple 受理</Button
              >
              <Button v-if="!s.revoked" variant="ghost" class="danger" @click="revoke">模拟撤销 A</Button>
            </div>
          </div>
          <div class="kv"><span>iPhone B · 独立订阅</span>测试提醒 0 条</div>
          <div class="kv"><span>企微与飞书</span>测试提醒 0 条</div>
        </template>
        <template v-else-if="s.desk === 'review'">
          <h2>个人续办</h2>
          <p class="muted">仅本人在这台 Mac 上核对 · 不会自动执行</p>
          <template v-if="s.mark && hasNote">
            <div class="box stack">
              <div class="row">
                <img :src="review" alt="" width="36" />
                <div>
                  <b>导出功能验证</b>
                  <p class="muted">来自 iPhone A · 成果 v{{ s.mark.version }}</p>
                </div>
              </div>
              <strong>{{ evidence[s.mark.index][1] }}</strong>
              <p class="memo">{{ s.mark.note || '未附备注' }}</p>
              <template v-if="stale">
                <p class="warn">
                  <TriangleAlert />原版 v{{ s.mark.version }} 已更新至 v{{
                    s.version
                  }}。请在手机重新选择证据，旧备注不会自动沿用。
                </p>
                <Button class="soft" @click="s.desk = 'work'">查看当前话题</Button>
              </template>
              <template v-else-if="!s.mark.opened">
                <Button class="primary" @click="viewNote">打开原版证据<ArrowRight /></Button>
              </template>
              <template v-else>
                <div class="finding">
                  <p class="muted">{{ evidence[s.mark.index][3] }}</p>
                  <p>{{ evidence[s.mark.index][2] }}</p>
                </div>
                <p class="good">
                  <CheckCircle2 />已定位 v{{ s.mark.version }} ·
                  {{ s.mark.checked ? '个人已核对' : '已打开' }}
                </p>
                <Button v-if="!s.mark.checked" class="primary" @click="s.mark.checked = true"
                  >标记已核对</Button
                >
                <small>工作树未写回 · 尚未签收</small>
              </template>
            </div>
          </template>
          <div v-else class="blank"><Inbox />暂时没有需要核对的标记</div>
          <Button
            class="soft"
            @click="() => { s.version++; s.read = false }"
            :disabled="stale"
            >模拟成果更新</Button
          >
        </template>
        <template v-else-if="s.desk === 'sync'">
          <h2>截图核对</h2>
          <p class="muted">客户管理 / 导出页面</p>
          <div class="box stack">
            <div class="row"><Paperclip /><b>界面截图 · 6 张</b></div>
            <div class="segments"><i v-for="n in 8" :key="n" :class="{ sent: n <= s.segments }" /></div>
            <div class="kv">
              <span>已确认段数</span
              >{{ s.revoked || s.kept || s.uploaded || s.uploadPending ? '暂存已清理' : s.segments + ' / 8' }}
            </div>
            <div class="kv"><span>主机实际受理</span>{{ s.uploadPending || s.uploaded ? 1 : 0 }} 次</div>
            <div class="kv"><span>其他待答</span>{{ s.checked ? '已提交 · 1 次' : '待处理' }}</div>
            <p class="muted">
              {{
                s.uploadPending
                  ? '主机已接单，手机尚未收到回执。'
                  : s.uploaded
                    ? '已核对同一笔回执。'
                    : '收齐并检查前不会创建任务。'
              }}
            </p>
          </div>
        </template>
        <template v-else-if="s.desk === 'other'">
          <h2>联系人去重</h2>
          <div class="agent row"><img :src="dev" alt="" />开发助手 <span class="muted">09:39</span></div>
          <p>已完成手机号格式统一，正在比对同一渠道内的重复记录。</p>
          <p class="muted">该事项独立运行，不受导出范围答复影响。</p>
          <Button class="soft" @click="s.desk = 'work'">返回导出验证</Button>
        </template>
        <template v-else>
          <div class="row title">
            <h2>导出功能验证</h2>
            <span class="state" :class="s.answer ? 'ok' : ''"
              ><Clock3 v-if="!s.answer" /><Check v-else />{{ phase }}</span
            >
          </div>
          <p class="muted">客户管理　/　导出优化　/　测试与验收</p>
          <div class="userline">验证联系人导出功能，重点检查筛选条件和大批量数据。</div>
          <div class="agent row"><img :src="qa" alt="" />测试助手 <span class="muted">09:41</span></div>
          <p>已准备 128 条联系人记录，其中 12 条已勾选。请确认本轮验证使用的导出范围。</p>
          <div v-if="!s.answer" class="box stack">
            <div class="row"><MessageSquareText /><b>导出哪些记录？</b></div>
            <p>{{ choices.join('　 /　 ') }}</p>
            <div class="divider" />
            <div class="actions">
              <Button class="soft" @click="reply(true)">Mac 先答全部</Button
              ><Button v-if="allowTest" variant="ghost" @click="sendAlert('waiting')"
                ><Bell />查看手机提醒</Button
              >
            </div>
          </div>
          <template v-else>
            <div class="receipt row"><CheckCircle2 />{{ s.by }} 已答复 · {{ s.answer }}</div>
            <div v-if="s.second" class="box stack">
              <b>下一张待办 · 导出格式</b>
              <p>请在原话题选择 CSV 或 XLSX。</p>
              <Button class="primary" @click="s.second = false">Mac 选择 CSV</Button>
            </div>
            <div v-else-if="!s.ended" class="actions">
              <Button class="primary" @click="finish()">模拟完成验证</Button
              ><Button class="soft" @click="finish(true)">模拟中断</Button>
            </div>
            <template v-else>
              <div class="box stack">
                <div class="row">
                  <FileSearch /><b>验证结果 · v{{ s.version }}</b>
                </div>
                <p>
                  {{
                    s.failed
                      ? '执行超时中断，已保留前 3 项结果。'
                      : '3 项通过，1 项失败。十万行导出超过目标时间。'
                  }}
                </p>
                <div class="marks"><i /><i /><i /><i /></div>
                <div class="actions">
                  <Button
                    v-if="allowTest && (s.followed || s.failed) && !s.device"
                    class="soft"
                    @click="sendAlert(s.failed ? 'failure' : 'done')"
                    ><Bell />查看结果提醒</Button
                  >
                  <Button
                    class="soft"
                    :disabled="!!stale"
                    @click="() => { s.version++; s.read = false }"
                    ><RefreshCcw />模拟换版</Button
                  >
                </div>
              </div>
              <Button v-if="hasNote" class="primary" @click="s.desk = 'review'"
                ><ClipboardCheck />查看个人续办<ArrowUpRight
              /></Button>
            </template>
          </template>
          <div class="desktop-foot"><ShieldCheck />原任务由办公室 Mac 执行</div>
        </template>
      </article>
    </div>
  </section>
</template>
