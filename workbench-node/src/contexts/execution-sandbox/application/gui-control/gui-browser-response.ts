import type { GuiRoundContext } from './gui-types.js'
import { checkUrlAgainstOriginPolicy } from '../../domain/gui-control-policy.js'

export function isTaskTabResponse(ctx: GuiRoundContext, data: Record<string, unknown>): boolean {
  if (!ctx.attachedExistingChrome) return true
  if (!ctx.activeBrowserTabId || !ctx.activeBrowserTargetId) return false
  const page = data.page as Record<string, unknown> | undefined
  if (Array.isArray(data.tabs) && !data.tabs.some(tab => tab && (tab.tab_id ?? tab.id) === ctx.activeBrowserTabId)) return false
  return (!data.target_id || data.target_id === ctx.activeBrowserTargetId) &&
    (!data.tab_id || data.tab_id === ctx.activeBrowserTabId) &&
    (!page?.tab_id || page.tab_id === ctx.activeBrowserTabId) &&
    (!data.active_tab_id || data.active_tab_id === ctx.activeBrowserTabId)
}

// Inspect every location before filtering tab metadata or sending snapshots to the model.
export function restrictedBrowserUrl(ctx: GuiRoundContext, data: Record<string, unknown>): string | undefined {
  const page = data.page as Record<string, unknown> | undefined
  const urls = [data.url, data.active_url, page?.url]
  if (Array.isArray(data.cross_origin_frames)) {
    for (const frame of data.cross_origin_frames) urls.push(typeof frame === 'string' ? frame : frame?.url)
  }
  if (Array.isArray(data.tabs)) {
    const active = data.active_tab_id ?? data.tab_id ?? ctx.activeBrowserTabId
    const current = data.tabs.find(tab => tab && (tab.tab_id ?? tab.id) === active)
    if (current) urls.push(current.url)
  }
  for (const url of urls) {
    if (typeof url !== 'string' || !url || url === 'about:blank') continue
    if (ctx.attachedExistingChrome && url.startsWith('about:blank#yss-')) continue
    if (checkUrlAgainstOriginPolicy(url, ctx.effectivePolicy.blockedSites, {
      selfWorkbenchPort: ctx.getSelfWorkbenchPort(),
    }).decision !== 'allow') return url
  }
  return undefined
}
