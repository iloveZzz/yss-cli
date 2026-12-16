import {watch} from 'vue'

// Programmatic dialogs and sheets have no Reka Trigger. Remember the visible
// launcher, not a menu item that will disappear when its popover closes.
export function useOverlayFocus(isOpen:()=>boolean) {
  let origin:HTMLElement|null = null
  watch(isOpen, open=>{
    if(!open)return
    const active=document.activeElement
    if(!(active instanceof HTMLElement))return
    const menu=active.closest('[data-slot="popover-content"]')
    origin=menu ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`) : active
  },{flush:'sync'})
  return (event:Event)=>{
    event.preventDefault()
    if(isOpen())return
    const top=document.querySelector('[data-slot="dialog-content"][data-state="open"]')
      ?? document.querySelector('[data-slot="sheet-content"][data-state="open"]')
    const trigger=origin
    origin=null
    if(top && !top.contains(trigger))return
    if(trigger?.getClientRects().length && !trigger.matches(':disabled,body')){
      trigger.focus({preventScroll:true})
      return
    }
    const next=top?.querySelector<HTMLElement>('button:not(:disabled)')
      ?? document.querySelector<HTMLElement>('.composer textarea:not(:disabled)')
      ?? document.querySelector<HTMLElement>('.system button')
    next?.focus({preventScroll:true})
  }
}
