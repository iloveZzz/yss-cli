import { reactive, computed } from 'vue'
export const scenes = ['首次添加', '仅同网', '满额修复', '核对异常']
type View = 'entry' | 'words' | 'fingerprint' | 'home' | 'done'
export const s = reactive({
  scene: 0,
  remote: false,
  lan: false,
  custom: false,
  deadline: 0,
  left: 0,
  round: 0,
  code: '',
  digits: '',
  clipboard: '',
  view: 'entry' as View,
  msg: '',
  macOK: false,
  approved: false,
  phoneOK: false,
  camera: true,
  quota: false,
  via: '',
  failures: 0,
})
export const repair = computed(() => s.scene === 2)
export const ready = computed(() => s.lan || (s.remote && (s.custom || !s.quota)))
export const cellular = computed(() => s.scene === 0)
export const words = computed(() =>
  s.round % 2 ? ['蓝月亮', '银火车', '金海星', '白雨伞'] : ['红苹果', '绿森林', '紫蝴蝶', '金风筝'],
)
export const name = computed(() => 'YSS-' + (0xb017103a + s.round * 5613).toString(16).toUpperCase())
export const time = computed(() => Math.floor(s.left / 60) + ':' + String(s.left % 60).padStart(2, '0'))
export const hasDigits = computed(
  () => s.left > 0 && !s.approved && (s.lan || (s.remote && !s.custom && !s.quota)),
)
export function end(msg = '', view: View = 'entry') {
  Object.assign(s, {
    deadline: 0,
    left: 0,
    code: '',
    digits: '',
    msg,
    view,
    macOK: false,
    phoneOK: false,
    approved: false,
    failures: 0,
  })
}
export function issue() {
  if (!ready.value) return
  end('', repair.value && s.view === 'home' ? 'home' : 'entry')
  s.code = String((386291 + 648709 * s.round++) % 1000000).padStart(6, '0')
  s.deadline = Date.now() + 120000
  s.left = 120
}
export function tick() {
  if (s.deadline) {
    s.left = Math.max(0, Math.ceil((s.deadline - Date.now()) / 1000))
    if (!s.left) end('设备码无效或已过期，请重新生成。')
  }
}
export function reset(scene = 0) {
  Object.assign(s, {
    scene,
    remote: scene === 2,
    custom: false,
    lan: scene !== 0,
    camera: true,
    quota: false,
    clipboard: '',
    via: '',
  })
  end('', scene === 2 ? 'home' : 'entry')
  if (scene === 1 || scene === 3) issue()
}
export function change(key: 'remote' | 'lan' | 'custom' | 'quota') {
  const home = s.view === 'home'
  s[key] = !s[key]
  if (key === 'custom') s.remote = true
  if (key === 'remote' && s.remote) s.custom = false
  if (ready.value && (!repair.value || s.left)) issue()
  else end('', home ? 'home' : 'entry')
}
export function input(v: string | number) {
  s.msg = ''
  const cleaned = String(v).normalize('NFKC').replace(/[\s-]/g, '')
  s.digits = /^\d{0,6}$/.test(cleaned) ? cleaned : ''
  if (s.digits.length === 6 && !cellular.value) find(false)
}
export function find(remote: boolean) {
  tick()
  if (s.digits.length !== 6) return
  if (remote ? !s.remote || s.custom || s.quota : !s.lan || cellular.value) {
    s.msg = remote ? '公共中继不可用，请检查 Mac 连接设置。' : '未发现工作台。可选择远程查找或粘贴链接。'
    return
  }
  if (!hasDigits.value || s.digits !== s.code) {
    s.msg = '设备码无效或已过期，请检查后重试。'
    if (s.left && ++s.failures >= 5) end('本次邀请已失效，请在 Mac 重新生成。')
    return
  }
  s.via = remote ? (cellular.value ? '跨网已验证 · 蜂窝网络' : '中继已通 · 跨网待实测') : '当前私网已连接'
  s.view = 'words'
  s.msg = ''
}
export function scan(paste = false) {
  tick()
  if (!paste && !s.camera) {
    s.msg = '相机权限未开启，可直接输入设备码。'
    return
  }
  if (!s.left || s.approved || (paste && s.clipboard !== s.code)) {
    s.msg = '请先在 Mac 生成有效邀请' + (paste ? '并复制链接。' : '。')
    return
  }
  if (cellular.value && (!s.remote || (s.quota && !s.custom))) {
    s.msg = '请回到 Mac 当前私网或开启远程连接。'
    return
  }
  s.msg = ''
  s.via =
    s.lan && !cellular.value
      ? '当前私网已连接'
      : cellular.value
        ? '跨网已验证 · 蜂窝网络'
        : '中继已通 · 跨网待实测'
  s.view = 'fingerprint'
}
export function confirm(side: 'mac' | 'phone') {
  tick()
  if (!s.left) return
  if (s.view === 'fingerprint') {
    end('', 'done')
    return
  }
  if (s.view !== 'words') return
  if (side === 'mac' && s.macOK) s.approved = true
  if (side === 'phone') s.phoneOK = true
  if (s.phoneOK && s.approved) end('', 'done')
}
