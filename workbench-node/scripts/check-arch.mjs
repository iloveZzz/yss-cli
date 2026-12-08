#!/usr/bin/env node
/**
 * Static architecture boundary gate for `workbench-node` (Phase 0: FR-01 / FR-11 / AC-01).
 * Runs in pure Node.js with zero Rust toolchain or external AST dependencies.
 *
 * Phase 0 Enforced invariants:
 * - R1  LEAF_BOUNDARY: `protocol.ts`, `protocol/*`, `client.ts`, `kernel/client.ts` must never import
 *       server/runtime/transport/storage/adapters/application/contexts/entrypoints or express/ws/node:sqlite.
 * - R2  ENTRY_ISOLATION: `desktop.ts`, `entrypoints/desktop/*`, `cli.ts`, `entrypoints/cli.ts` must never
 *       statically import server/store/transport/runtime/application/storage/contexts or express/ws/node:sqlite.
 *       (CLI may dynamically lazy-import server/store only inside serve/team-serve/offline-maintenance branches.)
 * - R3  ROOT_FREEZE: `workbench-node/src/*.ts|*.cts` is frozen to the explicit legacy allowlist (only shrinks).
 * - R5  NO_CIRCULAR_IMPORTS: zero static import/re-export cycles across `workbench-node/src/**`.
 * - R10 NO_ROUTE_PLATFORM_HARDCODE: `transport/http/routes/*` must query CapabilityPolicy instead of process.platform/arch.
 * - R11 WIRE_SCHEMA_POLICY: `transport/http/routes/*` and `protocol/contracts/*` must not use `.strict()` / `strictObject()`;
 *       high-sensitivity write entrypoints must wire `protocol/wire.ts` Fail-Closed helpers.
 * - Retained layered gates: NO_RAW_EXTENSION_STORE (`runtime/`, `transport/`, `application/`),
 *       NO_DIRECT_AGENT_HOST_IN_ROUTES (`transport/http/routes/`), PURE_STATE_MACHINE_BOUNDARY (`application/*-state-machine.ts`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const srcDir = join(rootDir, 'src')

/**
 * Frozen Phase 0 allowlist of legacy files permitted directly under `workbench-node/src/`.
 * Aligned with the 2026-12-08 baseline; strictly shrinks as modules migrate into `contexts/` / `kernel/` / `entrypoints/`.
 */
const ROOT_LEGACY_ALLOWLIST = new Set([
  'bot-avatar.ts',
  'bot-baseline-metrics.ts',
  'bot-cognitive-review.ts',
  'bot-context-sync.ts',
  'bot-coordinator-mandate.ts',
  'bot-delivery-evidence.ts',
  'bot-delivery-github-ci.ts',
  'bot-delivery-gitlab-ci.ts',
  'bot-delivery-prompt.ts',
  'bot-delivery-types.ts',
  'bot-delivery-worktree.ts',
  'bot-delivery.ts',
  'bot-episodic-log.ts',
  'bot-handoff.ts',
  'bot-l1-draft.ts',
  'bot-mandate-executors.ts',
  'bot-mandate-types.ts',
  'bot-mandate.ts',
  'bot-memory-evolution.ts',
  'bot-memory-facts.ts',
  'bot-memory-security.ts',
  'bot-overview.ts',
  'bot-queued-notes.ts',
  'bot-readonly-tools.ts',
  'bot-repo-facts.ts',
  'bot-search.ts',
  'bot-setup-guide.ts',
  'bot-structured-input.ts',
  'bot-team-bridge.ts',
  'bot-watchers.ts',
  'cli.ts',
  'client.ts',
  'desktop-selection.ts',
  'desktop.ts',
  'dsh-views.ts',
  'engineering.ts',
  'forge-reads.ts',
  'forge.ts',
  'history.ts',
  'home-maps.ts',
  'job-preview.ts',
  'js-yaml.d.ts',
  'local-activities.ts',
  'local-artifacts.ts',
  'local-backup-maintenance.ts',
  'local-bot-prompt.ts',
  'local-bot-rounds.ts',
  'local-bot-trace.ts',
  'local-bots-admin.ts',
  'local-bots.ts',
  'local-drafts.ts',
  'local-external.ts',
  'local-issue-lifecycle.ts',
  'local-progress-acceptance-rules.ts',
  'local-progress-archive-evidence.ts',
  'local-progress-archive-records.ts',
  'local-progress-archive.ts',
  'local-progress-observation.ts',
  'local-questions.ts',
  'local-records.ts',
  'local-recovery-disposal.ts',
  'local-run-activities.ts',
  'local-settings.ts',
  'menu-bar-preload.cts',
  'menu-bar.ts',
  'mr-triage.ts',
  'paths.ts',
  'progress-pilot-delivery.ts',
  'progress-pilot-local.ts',
  'progress-pilot-model.ts',
  'progress-pilot-team.ts',
  'progress-pilot.ts',
  'project-reads.ts',
  'protocol.ts',
  'prototype-files.ts',
  'repository-sources.ts',
  'scoped-verifier.ts',
  'server.ts',
  'spec-edit.ts',
  'spec-reads.ts',
  'store.ts',
  'unified-queue.ts',
  'wiki-files.ts',
  'wiki.ts',
  'workbench-navigation-preload.cts',
  'workbench.ts',
])

function walkTs(dir) {
  const results = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) results.push(...walkTs(full))
    else if (entry.endsWith('.ts') || entry.endsWith('.cts')) results.push(full)
  }
  return results.sort()
}

function extractStaticEdges(source) {
  const specs = []
  for (const match of source.matchAll(/^\s*(import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const kind = match[1]
    const isTypeOnly = /^\s*(?:import|export)\s+type\s+/.test(match[0])
    specs.push({ kind, specifier: match[2], isTypeOnly, raw: match[0].trim() })
  }
  return specs
}

function resolveImportPath(fromFile, specifier) {
  if (!specifier.startsWith('.')) return specifier
  const resolvedBase = resolve(fromFile, '..', specifier.replace(/\.js$/, '.ts').replace(/\.cjs$/, '.cts'))
  const rel = relative(srcDir, resolvedBase).replace(/\\/g, '/')
  if (existsSync(join(srcDir, rel))) return rel
  const indexRel = `${rel.replace(/\.ts$/, '')}/index.ts`
  if (existsSync(join(srcDir, indexRel))) return indexRel
  return rel
}

const violations = []
function fail(file, rule, detail) {
  violations.push({ file: relative(rootDir, file).replace(/\\/g, '/'), rule, detail })
}

// Parse authoritative 82-kind ownership registry from kernel/storage/record-ownership.ts for R7
const RECORD_KIND_OWNERS = new Map()
{
  const ownershipFile = join(srcDir, 'kernel/storage/record-ownership.ts')
  if (!existsSync(ownershipFile)) {
    fail(ownershipFile, 'SINGLE_WRITER_STORE', 'Missing kernel/storage/record-ownership.ts registry.')
  } else {
    const raw = readFileSync(ownershipFile, 'utf8')
    const sectionMap = [
      ['SPEC_GOVERNANCE_RECORD_KINDS', 'spec-governance'],
      ['DELIVERY_AUTONOMY_RECORD_KINDS', 'delivery-autonomy'],
      ['BOT_COGNITION_RECORD_KINDS', 'bot-cognition'],
      ['TEAM_FORGE_RECORD_KINDS', 'team-forge'],
      ['EXECUTION_SANDBOX_RECORD_KINDS', 'execution-sandbox'],
      ['KERNEL_RECORD_KINDS', 'kernel'],
    ]
    for (const [constName, owner] of sectionMap) {
      const m = raw.match(new RegExp(`export\\s+const\\s+${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as\\s+const`))
      if (!m) {
        fail(ownershipFile, 'SINGLE_WRITER_STORE', `Missing ${constName} array in record-ownership.ts.`)
        continue
      }
      const strRe = /'([a-zA-Z0-9_]+)'/g
      let sm
      while ((sm = strRe.exec(m[1])) !== null) {
        if (RECORD_KIND_OWNERS.has(sm[1])) {
          fail(ownershipFile, 'SINGLE_WRITER_STORE', `Duplicate owner registration for record kind "${sm[1]}".`)
        }
        RECORD_KIND_OWNERS.set(sm[1], owner)
      }
    }
    if (RECORD_KIND_OWNERS.size < 82) {
      fail(ownershipFile, 'SINGLE_WRITER_STORE', `Expected at least 82 registered active record kinds, found ${RECORD_KIND_OWNERS.size}.`)
    }
  }
}

const allFiles = walkTs(srcDir)
const graph = new Map()
const fileByRel = new Map()

for (const file of allFiles) {
  const rel = relative(srcDir, file).replace(/\\/g, '/')
  fileByRel.set(rel, file)
  const source = readFileSync(file, 'utf8')
  const edges = extractStaticEdges(source)

  const localTargets = []
  for (const edge of edges) {
    if (!edge.specifier.startsWith('.')) continue
    localTargets.push(resolveImportPath(file, edge.specifier))
  }
  graph.set(rel, localTargets)

  // R3: ROOT_FREEZE — forbid adding new business/source files directly under `workbench-node/src/`
  if (!rel.includes('/') && !ROOT_LEGACY_ALLOWLIST.has(rel)) {
    fail(file, 'ROOT_FREEZE', `New root source file "${rel}" is forbidden; place new modules under contexts/, kernel/, protocol/, transport/, or entrypoints/.`)
  }

  // R1: LEAF_BOUNDARY — protocol & client modules must remain server/storage-free
  if (rel === 'protocol.ts' || rel.startsWith('protocol/') || rel === 'client.ts' || rel === 'kernel/client.ts') {
    for (const imp of edges) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'express' ||
        target === 'ws' ||
        target === 'node:sqlite' ||
        target === 'server.ts' ||
        target === 'store.ts' ||
        target.startsWith('transport/') ||
        target.startsWith('runtime/') ||
        target.startsWith('adapters/') ||
        target.startsWith('application/') ||
        target.startsWith('storage/') ||
        target.startsWith('contexts/') ||
        target.startsWith('kernel/storage/') ||
        target.startsWith('entrypoints/')
      ) {
        fail(file, 'LEAF_BOUNDARY', `Leaf module "${rel}" must not import "${imp.specifier}".`)
      }
    }
  }

  // R2: ENTRY_ISOLATION — desktop & CLI entrypoints must not statically import server/storage implementations
  if (
    rel === 'desktop.ts' ||
    rel.startsWith('entrypoints/desktop/') ||
    rel === 'cli.ts' ||
    rel === 'entrypoints/cli.ts'
  ) {
    for (const imp of edges) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'server.ts' ||
        target === 'team/server.ts' ||
        target === 'store.ts' ||
        target === 'express' ||
        target === 'ws' ||
        target === 'node:sqlite' ||
        target.startsWith('transport/') ||
        target.startsWith('runtime/') ||
        target.startsWith('application/') ||
        target.startsWith('storage/') ||
        target.startsWith('contexts/') ||
        target.startsWith('kernel/storage/')
      ) {
        fail(file, 'ENTRY_ISOLATION', `Entry module "${rel}" must not statically import "${imp.specifier}".`)
      }
    }
  }

  // R10, R11 & retained route host isolation
  if (rel.startsWith('transport/http/routes/')) {
    if (/\bprocess\.(platform|arch)\b/.test(source)) {
      fail(file, 'NO_ROUTE_PLATFORM_HARDCODE', `Route module "${rel}" must query CapabilityPolicy instead of process.platform/arch.`)
    }
    if (/\.strict\s*\(\s*\)|\bstrictObject\s*\(/.test(source)) {
      fail(file, 'WIRE_SCHEMA_POLICY', `Route module "${rel}" must use wireObject() or parseSecurityConstraintObject() instead of .strict()/strictObject().`)
    }
    if (/\bbus\.emit\s*\(/.test(source)) {
      fail(file, 'NO_MANUAL_ROUTE_BUS_EMIT', `Route module "${rel}" must not manually call bus.emit(); UnitOfWork publishes post-commit events automatically.`)
    }
    for (const imp of edges) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (target === 'dsh-acp.ts' || target === 'pi-runtime.ts') {
        fail(file, 'NO_DIRECT_AGENT_HOST_IN_ROUTES', `Route module "${rel}" must access agent hosts through AgentRuntimeRegistry instead of "${imp.specifier}".`)
      }
    }
  }

  // R11: protocol/contracts/* must also obey WIRE_SCHEMA_POLICY
  if (rel.startsWith('protocol/contracts/')) {
    if (/\.strict\s*\(\s*\)|\bstrictObject\s*\(/.test(source)) {
      fail(file, 'WIRE_SCHEMA_POLICY', `Contract module "${rel}" must use wireObject() or parseSecurityConstraintObject() instead of .strict()/strictObject().`)
    }
  }

  // R11: High-sensitivity write entrypoints must wire bidirectional Fail-Closed gates from protocol/wire.ts
  if (
    rel === 'spec-edit.ts' ||
    rel === 'bot-mandate-types.ts' ||
    rel === 'bot-coordinator-mandate.ts' ||
    rel === 'unified-queue.ts' ||
    rel === 'local-recovery-disposal.ts' ||
    rel === 'local-backup-maintenance.ts'
  ) {
    const importsWire = edges.some(e => resolveImportPath(file, e.specifier) === 'protocol/wire.ts')
    if (!importsWire || !/\bparseSecurityConstraintObject\s*\(/.test(source) || !/\bassertMandatorySecurityConstraints\s*\(/.test(source)) {
      fail(file, 'WIRE_SCHEMA_POLICY', `High-sensitivity write entrypoint "${rel}" must enforce parseSecurityConstraintObject() and assertMandatorySecurityConstraints() from protocol/wire.ts.`)
    }
  }

  // R9: NO_DIRECT_AGENT_HOST — entire codebase outside contexts/agent-runtime/ must use AgentExecutionPort
  if (!rel.startsWith('contexts/agent-runtime/') && !rel.startsWith('adapters/agent-runtime/')) {
    for (const imp of edges) {
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'dsh-acp.ts' ||
        target === 'pi-runtime.ts' ||
        target === 'dsh-acp-edit-server.ts' ||
        target === 'pi-environment.ts' ||
        target.startsWith('contexts/agent-runtime/dsh/') ||
        target.startsWith('contexts/agent-runtime/pi/')
      ) {
        fail(file, 'NO_DIRECT_AGENT_HOST', `Module "${rel}" must use contexts/agent-runtime/index.ts (AgentExecutionPort) instead of "${imp.specifier}".`)
      }
    }
    if (/\b(?:runtimeHost|host)\s*[!=]==?\s*['"](?:pi|dsh)['"]/.test(source)) {
      fail(file, 'NO_DIRECT_AGENT_HOST', `Module "${rel}" must not branch on literal agent host ('pi'|'dsh'); delegate via AgentExecutionPort.`)
    }
  }
  // Cut pi -> dsh cross-coupling inside contexts/agent-runtime/
  if (rel.startsWith('contexts/agent-runtime/pi/')) {
    for (const imp of edges) {
      const target = resolveImportPath(file, imp.specifier)
      if (target.startsWith('contexts/agent-runtime/dsh/')) {
        fail(file, 'NO_DIRECT_AGENT_HOST', `Pi adapter module "${rel}" must not import DSH module "${imp.specifier}"; share helpers via contexts/agent-runtime/shared/.`)
      }
    }
  }

  // R12: MEMORY_SOVEREIGNTY — team/forge integration must never import or reference private memory/local facts
  if (
    rel.startsWith('contexts/team-forge/') ||
    rel.startsWith('team/') ||
    rel === 'bot-team-bridge.ts' ||
    rel === 'mr-triage.ts'
  ) {
    for (const imp of edges) {
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'bot-memory-facts.ts' ||
        target === 'bot-episodic-log.ts' ||
        target === 'bot-memory-evolution.ts' ||
        target === 'bot-memory-security.ts' ||
        target === 'bot-repo-facts.ts' ||
        target === 'bot-handoff.ts' ||
        target === 'bot-context-sync.ts' ||
        target.includes('bot-cognition/application/memory-context-compiler') ||
        target.includes('bot-cognition/infrastructure/')
      ) {
        fail(file, 'MEMORY_SOVEREIGNTY', `Team/Forge module "${rel}" must never import private memory module "${imp.specifier}".`)
      }
    }
    if (/\b(?:botMemoryJournal|botMemorySuppression|botMemoryTidyPlan|botEpisodicLog|botProjectFact|botProjectFactJournal|botHandoffDraft|botDistillRun)\b/.test(source)) {
      fail(file, 'MEMORY_SOVEREIGNTY', `Team/Forge module "${rel}" must never reference private memory or local project fact record kinds.`)
    }
  }

  // R8: NO_RAW_STORE_IN_TRANSPORT — transport/** must never import store.ts or access WorkbenchStore directly
  if (rel.startsWith('transport/')) {
    for (const imp of edges) {
      const target = resolveImportPath(file, imp.specifier)
      if (target === 'store.ts' || target === 'node:sqlite') {
        fail(file, 'NO_RAW_STORE_IN_TRANSPORT', `Transport module "${rel}" must not import "${imp.specifier}"; use typed context facades/repositories instead.`)
      }
    }
    if (/\bctx\.store\b|\bWorkbenchStore\b/.test(source)) {
      fail(file, 'NO_RAW_STORE_IN_TRANSPORT', `Transport module "${rel}" must not reference raw WorkbenchStore or ctx.store.`)
    }
  }

  // R7: SINGLE_WRITER_STORE — enforce single-writer record ownership across layered modules and context boundaries
  {
    const isRepositoryOrStorage =
      rel === 'store.ts' ||
      rel.startsWith('kernel/storage/') ||
      rel.startsWith('storage/repositories/') ||
      /^contexts\/[^/]+\/infrastructure\//.test(rel)
    const isProtectedLayered =
      rel.startsWith('runtime/') ||
      rel.startsWith('transport/') ||
      rel.startsWith('application/') ||
      /^contexts\/[^/]+\/(domain|application)\//.test(rel)

    // Allowlisted transitional application services inside bot-cognition that still receive WorkbenchStore via constructor
    const isTransitionalContextApp =
      rel === 'contexts/bot-cognition/application/conversational-setup-service.ts' ||
      rel === 'contexts/bot-cognition/application/watcher-target-adapter.ts'

    if (isProtectedLayered && !isRepositoryOrStorage && !isTransitionalContextApp) {
      if (/\.(extensionRows|extensionById|writeExtension|saveExtension|deleteExtension)\s*\(/.test(source)) {
        fail(file, 'SINGLE_WRITER_STORE', `Module "${rel}" must use its owning bounded-context repository instead of raw store extension calls.`)
      }
    }

    // Any explicit string-literal extension call inside contexts/<bc>/** must target ONLY kinds owned by <bc>
    const ctxMatch = rel.match(/^contexts\/([^/]+)\//)
    if (ctxMatch) {
      const ownBc = ctxMatch[1]
      const literalCallRe = /\.(?:extensionRows|extensionById|writeExtension|saveExtension|deleteExtension)\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/g
      let m
      while ((m = literalCallRe.exec(source)) !== null) {
        const kind = m[1]
        const owner = RECORD_KIND_OWNERS.get(kind)
        if (!owner) {
          fail(file, 'SINGLE_WRITER_STORE', `Context module "${rel}" accesses unregistered record kind "${kind}"; register it in kernel/storage/record-ownership.ts.`)
        } else if (owner !== ownBc) {
          fail(file, 'SINGLE_WRITER_STORE', `Context "${ownBc}" module "${rel}" must not directly access record kind "${kind}" owned by "${owner}".`)
        }
      }
    }
  }

  // R4: CONTEXT_BARREL_ONLY — any import into contexts/<bc>/* from outside that bounded context must target contexts/<bc>/index.ts
  {
    const ownContextMatch = rel.match(/^contexts\/([^/]+)\//)
    const ownContext = ownContextMatch ? ownContextMatch[1] : null
    for (const imp of edges) {
      const target = resolveImportPath(file, imp.specifier)
      const targetContextMatch = target.match(/^contexts\/([^/]+)\/(.+)$/)
      if (!targetContextMatch) continue
      const [, targetContext, targetSubpath] = targetContextMatch
      if (targetContext !== ownContext && targetSubpath !== 'index.ts') {
        fail(file, 'CONTEXT_BARREL_ONLY', `Module "${rel}" must import bounded context "${targetContext}" via "contexts/${targetContext}/index.ts" instead of "${imp.specifier}".`)
      }
    }
  }

  // R6: DOMAIN_PURITY — contexts/*/domain/** must have zero I/O, storage, transport, or concrete runtime imports
  if (/^contexts\/[^/]+\/domain\//.test(rel)) {
    for (const imp of edges) {
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'node:fs' ||
        target === 'node:fs/promises' ||
        target === 'node:child_process' ||
        target === 'node:net' ||
        target === 'node:http' ||
        target === 'node:https' ||
        target === 'node:sqlite' ||
        target === 'express' ||
        target === 'ws' ||
        target === 'store.ts' ||
        target.startsWith('kernel/storage/') ||
        target.startsWith('storage/') ||
        target.startsWith('transport/') ||
        target.startsWith('contexts/agent-runtime/')
      ) {
        fail(file, 'DOMAIN_PURITY', `Domain module "${rel}" must stay pure zero-I/O and must not import "${imp.specifier}".`)
      }
    }
  }

  // Retained pure state machine boundary
  if (rel.startsWith('application/') && rel.endsWith('-state-machine.ts')) {
    for (const imp of edges) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'node:fs' ||
        target === 'node:fs/promises' ||
        target === 'node:child_process' ||
        target === 'store.ts' ||
        target === 'dsh-acp.ts' ||
        target === 'pi-runtime.ts'
      ) {
        fail(file, 'PURE_STATE_MACHINE_BOUNDARY', `Pure state machine "${rel}" must not import "${imp.specifier}".`)
      }
    }
  }
}

// R5: NO_CIRCULAR_IMPORTS — global DFS cycle detection across all static import/re-export edges
{
  const state = new Map() // 0/undefined = unvisited, 1 = visiting, 2 = done
  const stack = []
  const reported = new Set()

  function dfs(node) {
    state.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue
      const st = state.get(next)
      if (st === 1) {
        const idx = stack.indexOf(next)
        const cycle = [...stack.slice(idx), next]
        // Canonicalize cycle key to avoid duplicate reports for the same ring
        const ring = cycle.slice(0, -1)
        const minIdx = ring.reduce((best, cur, i) => (cur < ring[best] ? i : best), 0)
        const canonical = [...ring.slice(minIdx), ...ring.slice(0, minIdx)].join(' -> ')
        if (!reported.has(canonical)) {
          reported.add(canonical)
          fail(fileByRel.get(node), 'NO_CIRCULAR_IMPORTS', `Circular import detected: ${cycle.join(' -> ')}`)
        }
      } else if (!st) {
        dfs(next)
      }
    }
    stack.pop()
    state.set(node, 2)
  }

  for (const rel of graph.keys()) {
    if (!state.get(rel)) dfs(rel)
  }
}

if (violations.length > 0) {
  console.error(`[check:arch] Found ${violations.length} architecture boundary violation(s):`)
  for (const v of violations) {
    console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`)
  }
  process.exit(1)
}

console.log(`[check:arch] OK (${allFiles.length} files verified, 0 violations)`)
