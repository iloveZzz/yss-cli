<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import {
  RotateCcw,
  Globe2,
  Laptop,
  Wifi,
  MonitorSmartphone,
  Signal,
  BatteryFull,
  Copy,
  ScanLine,
  Link2,
  CheckCircle2,
  ArrowLeft,
  Smartphone,
  Clock3,
} from '@lucide/vue'
import QrcodeVue from 'qrcode.vue'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { Checkbox } from './components/ui/checkbox'
import { Label } from './components/ui/label'
import {
  s,
  scenes,
  repair,
  ready,
  cellular,
  words,
  name,
  time,
  hasDigits,
  end,
  issue,
  tick,
  reset,
  change,
  input,
  find,
  scan,
  confirm,
} from './demo'
import brand from '@mobile/art/felt/blue.webp'
let clock: number
onMounted(() => {
  clock = window.setInterval(tick, 250)
})
onUnmounted(() => clearInterval(clock))
</script>
<template>
  <header class="top">
    <div class="wrap top-line">
      <div class="flex items-center gap-3">
        <img :src="brand" alt="" width="32" />
        <h1>公共中继与设备码</h1>
        <small class="offline">离线演练</small>
      </div>
      <Button class="line" @click="reset(s.scene)"><RotateCcw />重置</Button>
    </div>
    <nav class="wrap scenes" aria-label="演练场景">
      <a
        v-for="(label, index) in scenes"
        :key="label"
        :aria-current="index === s.scene ? 'page' : undefined"
        :href="'#' + index"
        @click.prevent="reset(index)"
        ><span>0{{ index + 1 }}</span
        >{{ label }}</a
      >
    </nav>
  </header>
  <main class="wrap">
    <div class="events">
      <div>
        <MonitorSmartphone />{{
          [
            '开启远程连接，然后在手机上输入设备码',
            '没有互联网，在同一 Wi-Fi 输入设备码',
            '从原设备发起修复，保留五台设备',
            '两端有一个词不同，请取消本次申请',
          ][s.scene]
        }}
      </div>
      <div>
        <Button class="line" :aria-pressed="!s.camera" @click="s.camera = !s.camera">禁用相机</Button>
        <Button class="line" :aria-pressed="s.quota" @click="change('quota')">配额耗尽</Button>
        <Button class="line" :disabled="!s.left" @click="end('设备码无效或已过期，请重新生成。')">模拟过期</Button>
      </div>
    </div>
    <div class="stage">
      <section class="desktop" aria-label="Mac 工作台">
        <div class="chrome"><i />本机设置　/　移动设备</div>
        <div class="settings">
          <div class="hostline">
            <div class="tile"><Laptop /></div>
            <div class="grow">
              <h2>我的 MacBook Pro</h2>
              <p>主机指纹　8F2A · 67CD</p>
            </div>
            <small class="state" :class="{ warn: !ready }">{{ ready ? '可以连接' : '未开放路径' }}</small>
          </div>
          <div class="group">
            <div class="row">
              <Wifi />
              <div class="grow">
                <b>当前私网</b>
                <p>{{ s.lan ? '工作室 Wi-Fi · 仅此网络' : '尚未选择网络' }}</p>
              </div>
              <Button class="line" :aria-pressed="s.lan" @click="change('lan')">{{
                s.lan ? '已开启' : '选择当前私网'
              }}</Button>
            </div>
            <div class="row">
              <Globe2 />
              <div class="grow">
                <b>允许远程连接</b>
                <p :class="{ warn: s.quota && !s.custom && s.remote }">
                  {{
                    !s.remote
                      ? '默认关闭 · 开启后可通过蜂窝网络连接'
                      : s.custom
                        ? '自定义中继 · 已连接'
                        : s.quota
                          ? '本月公共流量已用尽，可选私网或自定义中继'
                          : 'YSS 公共中继 · 已连接'
                  }}
                </p>
              </div>
              <Button
                aria-label="允许远程连接"
                :aria-pressed="s.remote"
                :class="s.remote ? 'line' : 'primary'"
                @click="change('remote')"
                >{{ s.remote ? '已开启' : '开启' }}</Button
              >
            </div>
            <div v-if="s.remote" class="row auto">
              <small>远程路径</small
              ><Button class="line" :aria-pressed="!s.custom" @click="s.custom && change('custom')"
                >YSS 公共中继</Button
              ><Button class="line" :aria-pressed="s.custom" @click="!s.custom && change('custom')"
                >自定义中继</Button
              >
            </div>
          </div>
          <h3>
            {{ repair ? '修复原设备' : '添加设备' }}
            <span>已配对 {{ repair ? 5 : s.view === 'done' ? 3 : 2 }}/5</span>
          </h3>
          <div v-if="s.view === 'done'" class="group row">
            <CheckCircle2 class="ok" />
            <div>
              <b>{{ repair ? '连接已修复' : '已添加我的 iPhone' }}</b>
              <p>{{ repair ? '原权限和资料已保留' : '普通协作 · L3 高权未开启' }} · 邀请已失效</p>
            </div>
          </div>
          <div v-else-if="s.view === 'words'" class="group pad" aria-live="polite">
            <div class="split">
              <b>我的 iPhone · {{ repair ? '修复原设备' : '申请加入' }}</b
              ><small><Clock3 />{{ time }}</small>
            </div>
            <div class="tokens">
              <strong v-for="word in words" :key="word">{{ word }}</strong>
            </div>
            <p v-if="s.approved" class="ok">已允许原申请，等待手机完成核对。</p>
            <template v-else>
              <div class="flex items-center gap-2">
                <Checkbox id="verified" v-model="s.macOK" /><Label for="verified">两端四个词及顺序完全一致</Label>
              </div>
              <div class="bottom">
                <Button class="line" @click="end('Mac 已拒绝本次申请。')">拒绝</Button
                ><Button class="primary" :disabled="!s.macOK || s.scene === 3" @click="confirm('mac')"
                  >允许此设备</Button
                >
              </div>
            </template>
            <Button class="plain mt-2" @click="end('邀请已取消。')">取消邀请</Button>
          </div>
          <div v-else-if="s.left" class="group pad">
            <div class="batch">
              <QrcodeVue render-as="svg" :value="'demo-only:' + s.code" :size="116" :margin="1" />
              <div>
                <div class="flex items-center gap-3">
                  <b>{{ hasDigits ? '设备码' : '扫码或粘贴链接' }}</b
                  ><small><Clock3 />{{ time }}</small>
                </div>
                <div v-if="hasDigits" class="digits">{{ s.code.slice(0, 3) }} {{ s.code.slice(3) }}</div>
                <p>
                  {{ s.lan ? '同网标识 ' + name : '' }}{{ s.lan && s.remote && !s.custom && !s.quota ? ' · ' : ''
                  }}{{ s.remote && !s.custom && !s.quota ? '可远程查找' : '' }}
                </p>
                <p v-if="s.custom">自定义中继请使用二维码或链接</p>
              </div>
            </div>
            <div class="bottom">
              <Button class="line" @click="issue"><RotateCcw />重新生成</Button>
              <Button class="line" @click="s.clipboard = s.code"
                ><Copy />{{ s.clipboard === s.code ? '已复制' : '复制链接' }}</Button
              >
              <Button class="plain" @click="end('本次邀请已取消。')">取消邀请</Button>
            </div>
          </div>
          <div v-else class="group row">
            <Smartphone />
            <div class="grow">
              <b>{{ repair ? '我的 iPhone' : '邀请一台 iPhone' }}</b>
              <p>
                {{ repair ? '更新路径，不占新名额' : ready ? '生成后两分钟内有效' : '请先选择可用的连接路径' }}
              </p>
            </div>
            <Button class="primary" :disabled="!ready" @click="issue">{{
              repair ? '修复连接' : '生成邀请'
            }}</Button>
          </div>
          <p class="mt-4">
            {{
              s.view === 'done' ? '本次邀请已结束。' : '请勿将二维码、设备码或链接发给其他人。'
            }}
            退出桌面后仍需常驻服务保持运行。
          </p>
        </div>
      </section>
      <section class="phone" aria-label="iPhone">
        <div class="iosbar">
          9:41<i /><span><Signal /><template v-if="cellular">5G</template><Wifi v-else /><BatteryFull /></span>
        </div>
        <div class="screen">
          <img :src="brand" alt="" width="48" class="mb-3 mt-2" />
          <h2>
            {{
              s.view === 'home'
                ? '我的主机'
                : s.view === 'done'
                  ? '已连接'
                  : s.view === 'words'
                    ? '核对提示词'
                    : s.view === 'fingerprint'
                      ? '核对主机'
                      : repair
                        ? '修复连接'
                        : '添加主机'
            }}
          </h2>
          <template v-if="s.view === 'entry'">
            <Button class="line" @click="scan()"
              ><ScanLine />{{ repair ? '扫码修复连接' : '扫描工作台二维码' }}</Button
            >
            <div class="group pad mt-4">
              <Label for="digits">{{ repair ? '输入六位修复码' : '输入六位设备码' }}</Label>
              <Input
                id="digits"
                class="num"
                inputmode="numeric"
                autocomplete="off"
                placeholder="000000"
                :model-value="s.digits"
                @update:model-value="input"
              />
              <p v-if="cellular">当前使用蜂窝网络，请主动选择远程查找。</p>
              <Button v-else class="primary" :disabled="s.digits.length !== 6" @click="find(false)"
                ><Wifi />在同一 Wi-Fi 查找</Button
              >
              <Button :class="cellular ? 'primary' : 'line'" :disabled="s.digits.length !== 6" @click="find(true)"
                ><Globe2 />通过远程中继查找</Button
              >
            </div>
            <Button class="plain" @click="scan(true)"><Link2 />粘贴完整配对链接</Button>
            <p v-if="s.msg" role="status" class="warn">{{ s.msg }}</p>
          </template>
          <div v-else class="group pad">
            <h4><Laptop />我的 MacBook Pro</h4>
            <p>主机指纹　8F2A · 67CD</p>
            <template v-if="s.view === 'home'">
              <p>连接地址已变化。使用这台 Mac 为原设备生成的邀请更新地址。</p>
              <Button class="primary" @click="s.view = 'entry'">修复原连接</Button>
            </template>
            <template v-else-if="s.view === 'words'">
              <div class="tokens">
                <strong v-for="(word, i) in words" :key="word">{{
                  s.scene === 3 && i === 2 ? '青雪山' : word
                }}</strong>
              </div>
              <p>与 Mac 逐一核对四个词和顺序。不同请取消。</p>
              <Button class="primary" :disabled="s.phoneOK" @click="confirm('phone')">{{
                s.phoneOK ? '已核对，等待 Mac 允许' : '四个词一致'
              }}</Button>
              <Button class="line" @click="end('已取消申请，未更改授权。')">不一致，取消</Button>
            </template>
            <template v-else-if="s.view === 'fingerprint'">
              <p>请与 Mac 上的主机指纹核对。</p>
              <Button class="primary" @click="confirm('phone')">指纹一致，继续</Button>
              <Button class="line" @click="s.view = 'entry'">返回</Button>
            </template>
            <template v-else>
              <small class="state">{{ s.via }}</small>
              <p>
                {{ repair ? '已更新路径。原会话、草稿、授权与回执已保留。' : '已完成配对。可继续跟进普通任务。' }}
              </p>
              <Button class="line" @click="reset(s.scene)"><ArrowLeft />重新演练</Button>
            </template>
          </div>
        </div>
        <div class="homebar" />
      </section>
    </div>
  </main>
</template>
