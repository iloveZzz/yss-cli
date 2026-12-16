import {computed,ref,watchEffect,watch,onMounted,onUnmounted} from 'vue'
import {useMediaQuery,useWindowSize} from '@vueuse/core'
import {defaults, family, themes, entrances, zooms, type Prefs} from './palettes'
type Change={values:Partial<Prefs>;reset?:boolean}
type Profile={pref:Prefs;levels:number[]}
const prefix='yss-appearance-prototype-only-20261216-'
const fresh=():Profile=>({pref:defaults(), levels:[100,100,100]})
const names=['个人工作台','测试工作台']
function read(n:number){
 const d=fresh()
 const data=JSON.parse(localStorage.getItem(prefix+n)||'{}')
 if(!data?.pref)return d
 const p=data.pref
 if(Number.isInteger(p.theme)&&themes[p.theme]) d.pref.theme=p.theme
 if(['浅色','深色','跟随系统'].includes(p.mode)) d.pref.mode=p.mode
 if(p.motion==='始终减弱') d.pref.motion=p.motion
 for(const key of ['ui','code','term'] as const)if(typeof p[key]==='string')d.pref[key]=p[key]
 d.levels=d.levels.map((v,i)=>zooms.includes(data.levels?.[i])?data.levels[i]:v)
 return d
}
export function useDemo(){
 const {height,width}=useWindowSize()
 const which=ref(0),slot=ref(0),offline=ref(false),deny=ref(false)
 const db=ref([fresh(),fresh()])
 function refresh(n:number){try{db.value[n]=read(n)}catch{offline.value=true}}
 names.forEach((_,n)=>refresh(n))
 function store(n:number,p:Profile){
  db.value[n]=p
  if(!offline.value)try{localStorage.setItem(prefix+n,JSON.stringify(p))}catch{offline.value=true}
 }
 function sync(e:StorageEvent){
  names.forEach((_,n)=>{if(!e.key||e.key===prefix+n)refresh(n)})
 }
 onMounted(()=>window.addEventListener('storage',sync))
 onUnmounted(()=>window.removeEventListener('storage',sync))
 const sysDark=useMediaQuery('(prefers-color-scheme: dark)'),sysReduce=useMediaQuery('(prefers-reduced-motion: reduce)')
 const mockDark=ref(false),mockReduce=ref(false), systemDark=computed(()=>sysDark.value||mockDark.value), systemReduce=computed(()=>sysReduce.value||mockReduce.value)
 const pref=computed(()=>db.value[which.value].pref)
 const scale=computed(()=>db.value[which.value].levels[slot.value])
 const preview=ref<number|null>(null)
 const live=computed(()=>preview.value??pref.value.theme)
 const dark=computed(()=>pref.value.mode==='深色'||(pref.value.mode==='跟随系统'&&systemDark.value))
 const reduced=computed(()=>systemReduce.value||pref.value.motion==='始终减弱')
 const locked=computed(()=>slot.value===2&&deny.value)
 const next=ref('正常'),problem=ref(''),pending=ref<Change|null>(null)
 const feedback=ref('')
 let timer:ReturnType<typeof setTimeout>|undefined
 function info(msg:string){
  clearTimeout(timer);feedback.value=msg;timer=setTimeout(()=>feedback.value='',2400)
 }
 const checking=computed(()=>problem.value==='待核对')
 const blocked=computed(()=>locked.value||checking.value)
 function cancel(){
  pending.value=null;problem.value='';preview.value=null;feedback.value=''
 }
 watch([slot,which,deny],()=>{cancel();next.value='正常'})
 function save(values:Partial<Prefs>,reset=false){
  if(blocked.value)return
  const mode=next.value;next.value='正常';cancel()
  if(mode==='失败'){
   problem.value='未保存';pending.value={values,reset}
   return
  }
  const n=which.value
  if(!offline.value)refresh(n)
  const data=db.value[n]
  const nextProfile={pref:{...data.pref,...values},levels:[...data.levels]}
  if(reset)nextProfile.levels[slot.value]=100
  if(mode==='待核对'){
   try{localStorage.setItem(prefix+n,JSON.stringify(nextProfile))}catch{offline.value=true}
   problem.value='待核对';pending.value={values,reset};return
  }
  store(n,nextProfile)
  info(reset?'已恢复共享外观和本入口缩放':offline.value?'已在此窗口应用':'外观已保存')
 }
 function resolve(){
  if(!pending.value)return
  if(checking.value){
   if(!offline.value)refresh(which.value)
   cancel();info(offline.value?'无法核对，保留上次已知设置':'已核对，已显示最新保存值');return
  }
  if(pending.value.reset){cancel();return}
  save(pending.value.values)
 }
 function zoom(x:number){
  if(!zooms.includes(x))return
  const n=which.value
  // 普通共享项待核对时，单独保存缩放，不覆写其他窗口刚保存的值。
  // 全部恢复也涉及本入口比例，先核实已受理的演示结果再应用新比例。
  if(checking.value&&pending.value?.reset)resolve()
  const shown=db.value[n]
  let latest=shown
  if(!offline.value)try{latest=read(n)}catch{offline.value=true}
  const levels=[...latest.levels]
  levels[slot.value]=x
  store(n,{...latest,levels})
  if(checking.value)db.value[n]={pref:shown.pref,levels}
  if(offline.value)info('缩放仅在此窗口临时生效')
 }
 function setContext(dir:number,entrance:number){
  if(!offline.value)refresh(dir)
  which.value=dir;slot.value=entrance
 }
 function resetDemo(){
  names.forEach((_,n)=>store(n,fresh()))
  setContext(0,0);deny.value=false;mockDark.value=false;mockReduce.value=false
  next.value='正常';cancel()
 }
 watchEffect(()=>{
  const root=document.documentElement
  const t=themes[live.value],p=pref.value,[bg,ink,accent,base]=t[dark.value?'dark':'light']
  const vars:Record<string,string>={bg,ink,accent,base,scale:String(scale.value/100),sans:family('ui',p.ui),mono:family('code',p.code),terminal:family('term',p.term)}
  for(const [k,v] of Object.entries(vars))root.style.setProperty('--'+k,v)
  root.dataset.short=String(height.value*100/scale.value<385)
  root.dataset.tiny=String(width.value*100/scale.value<420)
  root.dataset.palette=t.id;root.dataset.mode=dark.value?'dark':'light';root.dataset.reduce=String(reduced.value)
 })
 return {names,entrances,pref,preview,live,slot,which,locked,blocked,offline,deny,systemDark,systemReduce,mockDark,mockReduce,dark,reduced,scale,feedback,next,problem,pending,checking,cancel,save,zoom,resolve,setContext,resetDemo,info}
}
