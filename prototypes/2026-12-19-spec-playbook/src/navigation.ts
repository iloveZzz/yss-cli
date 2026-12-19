import { modes, type Mode, type Question } from './content'
export type Page = 'spec' | 'reader' | 'evidence'
export type ReaderState = {
  page:Page; id:string; q:string; back:string; source:string
  question:Question|''; scope:string; find:string; record:string; scenario:Mode
  directory:boolean; single:boolean
}
export function preset(mode:Mode):ReaderState{
  const view:ReaderState={page:'reader',id:'FR-03',q:'',back:'',source:'',question:'',scope:'',find:'',record:'',scenario:mode,directory:false,single:false}
  switch(mode){
    case 'prototype': case 'links': case 'multi': case 'history': case 'guide':
      view.page='evidence';view.question='看原型';break
    case 'compare': view.id='AC-02';break
    case 'evidence': case 'receipt': view.page='evidence';break
    case 'versions':
      view.page='evidence';view.scope='AC-02';view.id='AC-02'
      view.question='查实测';view.record='retry';view.single=true
      break
    case 'empty': view.page='evidence';view.scope='FR-03';view.question='看原型';break
    case 'summary': case 'error': view.page='evidence';view.question='查依据';break
  }
  return view
}
export function modeFromHash(){
  const hash=location.hash.slice(1).split('/')[0] || 'reader'
  return Object.hasOwn(modes,hash) ? hash as Mode : undefined
}
export type ScrollPoint={node:string; y:number}
export function remember(){
  return [...document.querySelectorAll<HTMLElement>('[data-scroll]')].filter(el=>el.getClientRects().length)
    .map(el=>({node:el.dataset.scroll!,y:el.scrollTop}))
}
export function restore(points:ScrollPoint[],key?:string){
  for(const point of points){
    const el=document.querySelector<HTMLElement>('[data-scroll="'+point.node+'"]')
    if(el)el.scrollTop=point.y
  }
  const target=key?document.querySelector<HTMLElement>('[data-key="'+CSS.escape(key)+'"]'):null
  const fallback=document.querySelector<HTMLElement>('.nav [aria-selected=true]')
  const focus=target?.getClientRects().length && !key?.startsWith('nav') ? target : fallback
  focus?.focus({preventScroll:true})
}
