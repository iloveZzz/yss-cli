// No URL, database details or project commands cross the desktop renderer bridge.
export type ExperienceScope={
  identity:string; task:string; revision:number; spec:string; version:string
}
export type ExperienceRequest=ExperienceScope & (
  | {action:'start';checks:{clause:string;token:string}[]}
  | {action:'state'}
  | {action:'stop';id:string}
)
export type ExperienceStep='preparing'|'refreshing'|'building'|'database'|'server'|'seeding'|'ready'|'stopping'
export type ExperienceView={
  phase:ExperienceStep|'idle'|'failed'
  id?:string; title?:string; hint?:string; message?:string; expires?:string; updated?:boolean; started?:string
}
export type ExperienceDestination={
  path:string;title:string;hint:string
  reveal?:'focus'|'unbound'|'notifications'
}
export type ExperienceAccess={
  id:string;number:number;origin:string;grant:string;destination:ExperienceDestination
  alternate:boolean;expires:string;updated?:boolean
}
