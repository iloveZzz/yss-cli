// Adapters for an offline browser demo. No workstation identity, project files or network.
import { ref } from 'vue'
export const dshReadOnlyView = ref(false)
export const dshWorkbenchPanel = ref(false)
export const expired = ref(false)
export const lastWorkbenchRoute = ref('/workbench')
export const nodeSession = ref<{ dataDir: string; isDefaultDataDir: boolean }>()
export const ensureNodeSession = async () => undefined
export const formatCliDataDirFlag = (dir:string) => dir
export const isMacPlatform = /Mac/.test(navigator.platform)
export function useDesktopWindow() {
  return { isMacPlatform, isDesktopElectron:false, desktopPlatform:'browser' as string,
    windowState:ref({fullScreen:false,focused:true,alwaysOnTop:false}),
    toggleAlwaysOnTop:()=>{},triggerTitleBarDoubleClick:()=>{} }
}
export type HomeFacilityAlert = never
export type WorkbenchHomeSummary = never
export interface ProjectRecord { id:string; name:string; active:boolean; rootPath:string }
export interface ProjectIcon { src:string }
export interface HomeImport { id:string; name:string }
export const homeName = (x:HomeImport) => x.name
export const useWorkbench = () => ({ liveChangeConnection: ref<AbortSignal>(),
  sourceVersions:ref<Record<string,number>>({}),
  snapshot:ref<{specs:{record:{id:string};content:{artifactDigest:string}}[]}>() })
export interface SourceDocument {specId:string;text:string;digest:string;readAt:string}
let documentText=''
export function setDocument(text:string) { documentText=text }
export async function loadSource(specId:string,_signal:AbortSignal):Promise<SourceDocument> {
  return { specId, text:documentText,digest:documentText,readAt:new Date().toISOString() }
}
export const errorMessage=(e:unknown)=>String(e)
export const dateLabel=(iso:string)=>new Date(iso).toLocaleString('zh-CN')
export async function loadDocument(..._args:unknown[]):Promise<never>{throw Error('演示只提供患者管理主规格。')}
export const loadAgentDocument=loadDocument,loadAgentSource=loadDocument,renderMermaid=loadDocument
