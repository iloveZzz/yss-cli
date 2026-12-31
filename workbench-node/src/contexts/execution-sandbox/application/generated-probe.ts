// This driver runs only inside the read-only macOS execution sandbox.
// Programs are data in a separate file. No expected return value or verdict
// is passed into project code. The parent makes every comparison.
export const probe=String.raw`
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
const root=process.cwd()
const read=(file)=>readFileSync(file,'utf8')
const request=JSON.parse(read('./workbench-input.json'))
const serialize=JSON.stringify.bind(JSON)
const out=process.stdout.write.bind(process.stdout)
const require=createRequire(import.meta.url)
const file=join(root,request.file)
const url=pathToFileURL(file).href
const wait=()=>delay(25)
function result(data) {
  const encoded=serialize(data)
  if(!encoded || encoded.length>65536) throw new Error('oversize')
  out('\n'+request.tag+encoded+'\n',()=>process.exit(0))
}
const inside=(p)=>p.startsWith(root+'/')&&!p.startsWith(root+'/node_modules/')
const resolveSource=(p)=>{
  for(const suffix of ['','.ts','.tsx','.mjs','.js','.vue','/index.ts','/index.js']){
    const name=p+suffix
    if(inside(name)&&existsSync(name)&&/\.(?:[cm]?[jt]s|vue)$/.test(name))return pathToFileURL(name).href
  }
}
function sfc(path) {
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc')
  const {descriptor:s,errors}=parse(read(path),{filename:path})
  if(errors.length||s.script?.src||s.template?.src||s.template?.lang)throw Error('vue')
  const id='yss'+Buffer.from(path).toString('hex').slice(-32)
  let source=''
  if(s.scriptSetup){
    source=compileScript(s,{id,inlineTemplate:true}).content
  } else {
    const script=s.script?compileScript(s,{id,genDefaultAs:'component'}):null
    const tpl=compileTemplate({id,source:s.template?.content||'',filename:path,
      compilerOptions:{bindingMetadata:script?.bindings}})
    if(tpl.errors.length)throw Error('template')
    source=(script?.content||'const component={}')+'\n'+tpl.code+
      '\nexport default Object.assign(component, { render })'
  }
  return stripTypeScriptTypes(source,{mode:'strip'})
}
registerHooks({
  resolve(spec,ctx,next){
    if(ctx.parentURL?.startsWith('file:')&&inside(fileURLToPath(ctx.parentURL))&&
        (spec.startsWith('@/')||spec.startsWith('./')||spec.startsWith('../'))){
      let name=spec.startsWith('@/')?join(root,'src',spec.slice(2)):resolve(dirname(fileURLToPath(ctx.parentURL)),spec)
      const selected=resolveSource(name)||(/\.js$/.test(name)&&resolveSource(name.slice(0,-3)+'.ts'))
      if(selected)return {url:selected,shortCircuit:true}
    }
    return next(spec,ctx)
  },
  load(name,ctx,next){
    if(name.startsWith('file:') && name.endsWith('.vue') && inside(fileURLToPath(name)))
      return {format:'module',shortCircuit:true,source:sfc(fileURLToPath(name))}
    return next(name,ctx)
  }
})
async function call() {
  const mod=await import(url)
  const fn=mod[request.member]??mod.default?.[request.member]
  if(typeof fn!=='function')throw Error('export')
  const responses=[]
  for(const row of request.rows){
    try {
      const value=await fn(...row.args)
      const encoded=serialize(value,(_,v)=>{
        if(typeof v==='number'&&!Number.isFinite(v)||v===undefined||typeof v==='function'||typeof v==='symbol')throw Error('value')
        return v
      })
      if(!encoded||encoded.length>4096)throw Error('value')
      responses.push({value:JSON.parse(encoded)})
    }catch{responses.push({fault:'exception'})}
  }
  return responses
}
const clean=(s)=>(s??'').normalize('NFKC').trim().replace(/\s+/gu,'')
function controls(doc) {
  const all=(query)=>Array.from(doc.querySelectorAll(query))
  const visible=e=>{
    for(let p=e;p;p=p.parentElement){
      if(p.hidden||p.getAttribute('aria-hidden')==='true'||p.closest('template,script,style,noscript,head'))return false
      const style=doc.defaultView.getComputedStyle(p)
      if(style.display==='none'||style.visibility==='hidden'||style.opacity==='0')return false
    }
    return true
  }
  const selected=(items)=>{
    if(items.length!==1)throw Error('control')
    return items[0]
  }
  const enabled=(e)=>!e.matches(':disabled')&&!e.closest('[inert],[aria-disabled="true"]')
  const caption=e=>[e.getAttribute('aria-label'),e.getAttribute('placeholder'),e.id,e.name,
     ...Array.from(e.labels??[]).map(t=>t.textContent.trim().replace(/[:：]$/,''))]
  const control=(label)=>selected(all('input:not([type="hidden"],[type="password"],[type="file"],[type="submit"]),textarea,select')
      .filter(e=>visible(e)&&(!label||caption(e).some(v=>clean(v)===clean(label)))))
  const button=(label)=>selected(all('button,[role="button"]').filter(e=>visible(e)&&
      [e.textContent,e.getAttribute('aria-label')].some(v=>clean(v)===clean(label))))
  function hasText(label,partial) {
    const wanted=label.trim().normalize('NFC')
    let found=false
    const visit=node=>{
      if(node.nodeType===3) return node.nodeValue
      if(node.nodeType!==1||!visible(node)||node.matches('option,template,script,style'))return ''
      const pieces=Array.from(node.childNodes).map(visit)
      const joined=pieces.join('')
      if([joined,...pieces].some(t=>partial?t.includes(wanted):t.trim().normalize('NFC')===wanted)) found=true
      return joined
    }
    visit(doc.body)
    return found
  }
  function observe(c) {
    if(c.read==='visible'||c.read==='contains')return hasText(c.label,c.read==='contains')
    if(c.read==='enabled')return enabled(button(c.label))
    if(c.read==='count'){
      const list=selected(all(c.label==='表格'?'table':'ul,ol,[role="list"]').filter(visible))
      return Array.from(list.querySelectorAll(c.label==='表格'?'tbody tr':'li,[role="listitem"]')).filter(visible).length
    }
    const el=control(c.label)
    if(c.read==='checked'){
      if(!['checkbox','radio'].includes(el.type))throw Error('type')
      return el.checked
    }
    if(c.read==='value')return el.value
    throw Error('check')
  }
  function perform(s) {
    const el=s.do==='click'?button(s.label):s.do==='enter'?doc.activeElement:control(s.label)
    if(!el||!enabled(el)||el.readOnly||el===doc.body)throw Error('disabled')
    el.focus()
    const event=(name)=>el.dispatchEvent(new doc.defaultView.Event(name,{bubbles:true}))
    if(s.do==='click'){el.click();return}
    if(s.do==='enter'){
      const init={bubbles:true,cancelable:true,key:'Enter',code:'Enter',keyCode:13,which:13}
      const proceed=el.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',init))
      if(proceed&&el.form&&el.tagName==='INPUT')el.form.requestSubmit()
      el.dispatchEvent(new doc.defaultView.KeyboardEvent('keyup',init))
      return
    }
    if(s.do==='check'||s.do==='uncheck'){
      if(!['checkbox','radio'].includes(el.type))throw Error('type')
      if(el.checked!==(s.do==='check'))el.click()
      return
    }
    if(s.do==='select'){
      const opt=selected(Array.from(el.options).filter(o=>clean(o.textContent)===clean(s.value)&&!o.disabled))
      el.value=opt.value
    } else el.value=s.do==='clear'?'':s.value
    event('input');event('change')
  }
  return {observe,perform}
}
async function page(){
  const {JSDOM,VirtualConsole}=require(request.dom)
  const html=file.endsWith('.html')
  const responses=[]
  let dom
  for(const row of request.rows){
    let app,err=false
    try{
      if(!dom||html){
        const vc=new VirtualConsole()
        vc.on('jsdomError',()=>{err=true})
        dom=new JSDOM(html?read(file):'<div id="app"></div>',{url:'https://workbench.invalid/',runScripts:'outside-only',virtualConsole:vc,pretendToBeVisual:true})
        const w=dom.window
        for(const key of ['window','document','navigator','Document','DocumentFragment','ShadowRoot','EventTarget','SVGElement','Element','Node','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLButtonElement','MouseEvent','KeyboardEvent','CustomEvent','Event','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','location','history','localStorage','sessionStorage'])
          Object.defineProperty(globalThis,key,{value:w[key],configurable:true,writable:true})
        w.addEventListener('error',()=>{err=true})
      }
      const doc=dom.window.document
      if(html){
        for(const s of doc.querySelectorAll('script')){
          if(s.type&&!['text/javascript','application/javascript','module'].includes(s.type))throw Error('script')
          const src=s.getAttribute('src')
          const path=src&&resolve(dirname(file),src)
          if(path&&(!inside(path)||!/\.[cm]?js$/.test(path)))throw Error('script path')
          if(s.type==='module'&&path)await import(pathToFileURL(path).href+'?run='+responses.length)
          else dom.window.eval(path?read(path):s.textContent)
        }
      } else {
        const {createApp,nextTick}=require('vue')
        const component=(await import(url)).default
        if(!component)throw Error('vue')
        app=createApp(component)
        app.config.errorHandler=()=>{err=true}
        app.mount('#app')
        await nextTick()
      }
      await wait()
      const {observe,perform}=controls(doc)
      const before=row.reads.map(c=>{try{return observe(c)}catch{return null}})
      for(const action of row.actions){perform(action);await wait()}
      await delay(350)
      const after=row.reads.map(observe)
      if(err)throw Error('page')
      responses.push({before,after})
    }catch{responses.push({fault:'control'})}
    finally{
      app?.unmount()
      if(html)dom?.window.close()
      else if(dom){dom.window.localStorage.clear();dom.window.sessionStorage.clear()}
    }
  }
  dom?.window.close()
  return responses
}
try {result(await (request.engine==='dom'?page():call()))}
catch{process.exit(2)}
`
