import { existsSync } from 'node:fs'
import { WorkbenchError } from '../../../protocol.js'
import { discoverApplication, type AppPlan, type Source, nodePath } from '../infrastructure/application-build.js'
import { parseRecipe } from '../infrastructure/application-steps.js'

/** An unavailable independent run must not prevent an unrelated authorized
 * writer from preparing and checking a candidate. Keep the reason visible. */
export function inspectLocalApplication(projects:Source[],reviewPath:string,spec:string,
  items:string[],requiresPage:boolean): { app?:AppPlan; issue?:string } {
  try {
    const app=discoverApplication(projects,reviewPath,spec)
    if (!app) return requiresPage ? {issue:'缺少受支持的页面入口，尚未安排浏览器实测。'} : {}
    if (process.platform!=='darwin' || !existsSync('/usr/bin/sandbox-exec') || !existsSync(nodePath()))
      return {issue:'本机缺少受限联调所需的 macOS 沙箱或 Node 运行环境。'}
    if (!existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'))
      return {issue:'本机缺少独立浏览器 Chrome，尚不能运行页面验收。'}
    if (app.recipe) parseRecipe(JSON.parse(app.recipe),items)
    return {app}
  } catch(error) {
    return {issue:error instanceof WorkbenchError ? error.message : '无法核对运行入口或独立验收步骤，请检查本版基线和配置。'}
  }
}
