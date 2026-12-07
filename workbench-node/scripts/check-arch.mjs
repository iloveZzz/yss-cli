#!/usr/bin/env node
/**
 * Static architecture boundary gate for `workbench-node` (FR-10 / AC-10).
 * Runs in pure Node.js with zero Rust toolchain or external AST dependencies.
 *
 * Enforced invariants:
 * 1. LEAF_BOUNDARY: `protocol.ts`, `protocol/*`, `client.ts` must never import
 *    server/runtime/transport/storage/adapters/application or express/ws/node:sqlite.
 * 2. DESKTOP_ENTRY_BOUNDARY: `desktop.ts` must never statically import server routes,
 *    runtime composition, application, or storage.
 * 3. NO_ROUTE_PLATFORM_HARDCODE: `transport/http/routes/*` must query CapabilityPolicy
 *    instead of hardcoding `process.platform` or `process.arch`.
 * 4. NO_STRICT_WIRE_SCHEMA: `transport/http/routes/*` must not use `.strict()` / `z.strictObject`
 *    on cross-process wire schemas (use `wireObject` or `parseSecurityConstraintObject`).
 * 5. NO_RAW_EXTENSION_STORE: `runtime/*`, `transport/*`, and `application/*` must never call
 *    raw `extensionRows`/`extensionById`/`writeExtension`/`saveExtension`/`deleteExtension` directly.
 * 6. NO_DIRECT_AGENT_HOST_IN_ROUTES: `transport/http/routes/*` must go through AgentRuntimeRegistry
 *    instead of importing `dsh-acp` or `pi-runtime` directly.
 * 7. PURE_STATE_MACHINE_BOUNDARY: `application/delivery/*-state-machine.ts` must stay pure
 *    (no `node:fs`, `node:child_process`, `store`, `dsh-acp`, or `pi-runtime`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const srcDir = join(rootDir, 'src')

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

function extractImports(source) {
  const specs = []
  for (const match of source.matchAll(/^\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const isTypeOnly = /^\s*import\s+type\s+/.test(match[0])
    specs.push({ specifier: match[1], isTypeOnly, raw: match[0].trim() })
  }
  return specs
}

function resolveImportPath(fromFile, specifier) {
  if (!specifier.startsWith('.')) return specifier
  const resolved = resolve(fromFile, '..', specifier.replace(/\.js$/, '.ts'))
  return relative(srcDir, resolved).replace(/\\/g, '/')
}

const violations = []
function fail(file, rule, detail) {
  violations.push({ file: relative(rootDir, file).replace(/\\/g, '/'), rule, detail })
}

for (const file of walkTs(srcDir)) {
  const rel = relative(srcDir, file).replace(/\\/g, '/')
  const source = readFileSync(file, 'utf8')
  const imports = extractImports(source)

  // Rule 1: Leaf protocol & client modules
  if (rel === 'protocol.ts' || rel.startsWith('protocol/') || rel === 'client.ts') {
    for (const imp of imports) {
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
        target.startsWith('storage/')
      ) {
        fail(file, 'LEAF_BOUNDARY', `Leaf module "${rel}" must not import "${imp.specifier}".`)
      }
    }
  }

  // Rule 2: Desktop entry boundary
  if (rel === 'desktop.ts') {
    for (const imp of imports) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'server.ts' ||
        target === 'store.ts' ||
        target === 'express' ||
        target === 'node:sqlite' ||
        target.startsWith('transport/') ||
        target.startsWith('runtime/') ||
        target.startsWith('application/') ||
        target.startsWith('storage/')
      ) {
        fail(file, 'DESKTOP_ENTRY_BOUNDARY', `Desktop entry must not statically import "${imp.specifier}".`)
      }
    }
  }

  // Rules 3, 4, 6: Transport HTTP routes
  if (rel.startsWith('transport/http/routes/')) {
    if (/\bprocess\.(platform|arch)\b/.test(source)) {
      fail(file, 'NO_ROUTE_PLATFORM_HARDCODE', `Route module "${rel}" must query CapabilityPolicy instead of process.platform/arch.`)
    }
    if (/\.strict\s*\(\s*\)|\bstrictObject\s*\(/.test(source)) {
      fail(file, 'NO_STRICT_WIRE_SCHEMA', `Route module "${rel}" must use wireObject() or parseSecurityConstraintObject() instead of .strict()/strictObject().`)
    }
    for (const imp of imports) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (target === 'dsh-acp.ts' || target === 'pi-runtime.ts') {
        fail(file, 'NO_DIRECT_AGENT_HOST_IN_ROUTES', `Route module "${rel}" must access agent hosts through AgentRuntimeRegistry instead of "${imp.specifier}".`)
      }
    }
  }

  // Rule 5: No raw extension-table access in layered runtime/transport/application
  if (rel.startsWith('runtime/') || rel.startsWith('transport/') || rel.startsWith('application/')) {
    if (/\.(extensionRows|extensionById|writeExtension|saveExtension|deleteExtension)\s*\(/.test(source)) {
      fail(file, 'NO_RAW_EXTENSION_STORE', `Layered module "${rel}" must use storage/repositories instead of raw store extension calls.`)
    }
  }

  // Rule 7: Pure state machines must remain side-effect free
  if (rel.startsWith('application/') && rel.endsWith('-state-machine.ts')) {
    for (const imp of imports) {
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

if (violations.length > 0) {
  console.error(`[check:arch] Found ${violations.length} architecture boundary violation(s):`)
  for (const v of violations) {
    console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`)
  }
  process.exit(1)
}

console.log(`[check:arch] OK (${walkTs(srcDir).length} files verified, 0 violations)`)
