import { ipcRenderer } from 'electron'

// This preload is used for the local toolbar only. The business view is a
// separate, sandboxed WebContents with no preload or IPC bridge.
window.addEventListener('DOMContentLoaded',()=>{
  for (const button of document.querySelectorAll('button'))
    button.addEventListener('click',()=>ipcRenderer.send('experience:toolbar',button.id))
  const title=document.querySelector('strong')!
  const address=document.querySelector('input')!
  const hint=document.querySelector('p')!
  const staff=document.querySelector<HTMLButtonElement>('#staff')!
  const fresh=document.querySelector<HTMLButtonElement>('#fresh')!
  address.addEventListener('focus',()=>address.select())
  ipcRenderer.on('experience:state',(_event,data:{
    title:string;url:string;hint:string;other:boolean;alternate:boolean;busy:boolean;secondary:boolean;warn:boolean
  })=>{
    title.textContent=data.title
    title.title=data.title
    if (address.value!==data.url) address.value=data.url
    hint.textContent=data.hint
    hint.title=data.hint
    hint.classList.toggle('warn',data.warn)
    staff.hidden=!data.alternate
    staff.textContent=data.other?'切回员工甲':'切换员工'
    staff.title=data.other?'当前为员工乙，切回员工甲':'当前为员工甲，换成独立的员工乙'
    fresh.textContent=data.secondary?'返回原页':'新页打开'
    fresh.title=data.secondary?'回到之前的体验页面':'在全新页面打开当前网址'
    for (const button of document.querySelectorAll('button'))
      button.disabled=button.id!=='back' && (data.busy || (button.id==='fresh' && !data.url))
  })
})
