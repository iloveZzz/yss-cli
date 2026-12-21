import { WorkbenchError } from '../../../../protocol.js'
import { asObject } from '../local-bot-prompt.js'
import type { RoundRuntimeContext } from './round-types.js'
export function observations(store: RoundRuntimeContext['store'], jobId: string, through = Infinity) {
  const ids: number[] = []
  const reads = new Map<string, string>()
  let executed = false
  let tested = false
  let lastTest = 0, lastWrite = 0, lastBrowser = 0, failedTest = false
  let commandTest: { event:number; operation:string; exitCode?:number } | undefined
  const changes = new Map<string,string>()
  const tools = new Set<string>()
  let cursor = 0
  for (;;) {
    const page = store.jobEvents(jobId, cursor)
    for (const event of page.items) {
      if (event.id > through) break
      const record = asObject(event.payload)
      if (event.kind === 'agentFileWritten') {
        lastWrite = event.id
        tools.clear()
        executed = tested = false
        ids.length = 0
        if (typeof record.projectId === 'string' && typeof record.path === 'string' && typeof record.afterDigest === 'string')
          changes.set(record.projectId + ':' + record.path, record.afterDigest)
        if (typeof record.path === 'string') reads.delete(record.projectId + ':' + record.path)
      }
      if (event.kind === 'agentFileRead' && typeof record.projectId === 'string' && typeof record.path === 'string' &&
          typeof record.digest === 'string') {
        reads.set(record.projectId + ':' + record.path, record.digest)
        ids.push(event.id)
      }
      if (event.kind === 'botGuiEvidence' && record.jobId === jobId && record.route === 'browser_dom' && record.outcome !== 'confirmed') {
        tools.delete('cua_get_browser_state')
        lastBrowser = 0
      }
      if (event.kind === 'botGuiEvidence' && record.jobId === jobId && record.route === 'browser_dom' && record.outcome === 'confirmed') {
        tools.add(String(record.toolName))
        if (record.toolName !== 'cua_browser_prepare') ids.push(event.id)
        if (record.toolName === 'cua_get_browser_state' || record.observation === 'verified') {
          tools.add('cua_get_browser_state')
          lastBrowser = lastTest = event.id
          failedTest = false
        } else if (record.toolName !== 'cua_browser_prepare') {
          tools.delete('cua_get_browser_state')
          lastBrowser = 0
        }
      }
      if (event.kind !== 'piTool') continue
      const op = String(record.operation ?? record.name)
      const success = record.status === 'completed' && !record.isError && (record.exitCode == null || record.exitCode === 0)
      const failed = typeof record.exitCode === 'number' && record.exitCode > 0 && ['completed','failed'].includes(String(record.status))
      const command = String(record.message ?? '').trim()
      // Generic shells, search and a model reply cannot establish a test.
      const test = /^(run_verifier|verify_project|test)$/.test(op) ||
        /^(bash|shell|command|exec_command|run_command)$/.test(op) &&
        /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test(?:[:\s]|$)|(?:pnpm exec |npx )?(?:vitest|jest|playwright test|pytest|go test|cargo test|node --test|python3? -m pytest)(?:\s|$)|(?:\.\/)?(?:mvnw?|gradlew?) (?:test|verify)(?:\s|$))/.test(command) &&
        !/[;&|＄$<>\x60\n]/.test(command)
      if (test && (success || failed)) {
        tested = true
        failedTest = failed
        commandTest = {event:event.id,operation:op,exitCode:typeof record.exitCode === 'number' ? record.exitCode : undefined}
        lastTest = event.id
        ids.push(event.id)
      } else if (success && ['git_diff','grep'].includes(op)) ids.push(event.id)
      if (success && (test || ['git_diff','grep'].includes(op))) executed = true
    }
    if (!page.hasMore || !page.items.length || page.nextAfter <= cursor || page.nextAfter >= through) break
    cursor = page.nextAfter
  }
  return { tools, reads, changes, commandTest, executed, tested, lastWrite, lastTest, lastBrowser, failedTest, ids: ids.slice(-64) }
}

export function requireBrowser(tools: Set<string>, claimed: string) {
  const missing = !tools.has('cua_get_browser_state') ? '页面读取'
    : /点击|单击|双击|\bclick\b/i.test(claimed) && !tools.has('cua_browser_click') && !tools.has('cua_browser_pointer') ? '点击'
    : /输入了|填入|键入|\btype\b/i.test(claimed) && !tools.has('cua_browser_type') ? '输入' : ''
  if (missing) throw new WorkbenchError('CONFLICT', '缺少本轮受控浏览器的' + missing + '记录。请先按实际页面验证，无法完成时报告受阻或未测。', 409)
}

export function assertBrowserEvidence(store: RoundRuntimeContext['store'], jobId: string, claimed: string) {
  requireBrowser(observations(store, jobId).tools, claimed)
}
