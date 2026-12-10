#!/usr/bin/env node
/**
 * TS Compiler API AST-based static architecture boundary gate for `workbench-node` (R1–R15).
 * Runs in pure Node.js using the repo's existing `typescript` devDependency (zero Cargo/rustc).
 *
 * Active rules:
 * - R1  LEAF_BOUNDARY: `protocol.ts`, `protocol/*`, `client.ts`, `kernel/client.ts` stay server/storage-free.
 * - R2  ENTRY_ISOLATION: `desktop.ts`, `entrypoints/desktop/*`, `cli.ts`, `entrypoints/cli.ts` never statically
 *       import server/store/contexts/transport/runtime; dynamic lazy-import in `cli.ts` allowed only for
 *       `entrypoints/server.js`, `entrypoints/team-server.js`, `team/server.js`, and `store.js`.
 * - R3  ROOT_FREEZE: `workbench-node/src/*.ts|*.cts` frozen to explicit allowlist (shrinks to 8 stable root files).
 * - R4  CONTEXT_BARREL_ONLY: cross-context static/dynamic imports into `contexts/<bc>/*` must target `index.ts`.
 * - R5  NO_CIRCULAR_IMPORTS: zero static import/re-export cycles across `workbench-node/src/**`.
 * - R6  DOMAIN_PURITY: `contexts/<bc>/domain/**` stays pure zero-I/O.
 * - R7  SINGLE_WRITER_STORE: 93 active record kinds registered in `kernel/storage/record-ownership.ts`;
 *       layered modules never call raw store extension methods; contexts and legacy root business files
 *       only access registered kinds owned by their domain (tracks string literals AND local const bindings);
 *       `contexts/capability-tools` & `contexts/agent-runtime` own zero SQLite kinds and must never import `store.ts`.
 * - R8  NO_RAW_STORE_IN_TRANSPORT: `transport/**` never imports `store.ts` or references `WorkbenchStore`/`ctx.store`.
 * - R9  NO_DIRECT_AGENT_HOST: code outside `contexts/agent-runtime/` uses `AgentExecutionPort` (zero pi/dsh branches).
 * - R10 NO_ROUTE_PLATFORM_HARDCODE: `transport/http/routes/*` queries CapabilityPolicy instead of process.platform/arch.
 * - R11 WIRE_SCHEMA_POLICY: routes & contracts avoid `.strict()`/`strictObject()`; high-sensitivity write entrypoints
 *       enforce `protocol/wire.ts` Fail-Closed helpers.
 * - R12 MEMORY_SOVEREIGNTY: `team-forge`/`team/`/`bot-team-bridge`/`mr-triage` never touch private memory or local
 *       project facts; `contexts/capability-tools` never imports `contexts/bot-cognition`.
 * - R13 NO_INFRA_BARREL_LEAK (Phase C gate, controlled by ACTIVE_PHASE_GATES.R13): `contexts/<bc>/index.ts` must not
 *       export `./infrastructure/**`, `agent-runtime/{dsh,pi}/**`, `*_KIND` constants, or `export *` leaks
 *       (`export { create...Context } from './bootstrap.js'` is explicitly allowed).
 * - R14 FILE_SIZE_BUDGET: new files hard cap <= 800 LOC; existing >=800 LOC files locked in strictly-shrinking ratchet.
 * - R15 NO_DEAD_REPOSITORY_OR_UOW_BYPASS (Phase B gate, controlled by ACTIVE_PHASE_GATES.R15):
 *       forbids 0-caller `*Repository`/`TypedCollection` exports and `unitOfWork.publishNow()` bypasses.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const srcDir = join(rootDir, 'src')

const ACTIVE_PHASE_GATES = {
  R13: true,  // Enabled in Phase C: Deep Context Facades (0 infra/dsh/pi value leaks, 0 *_KIND, 0 export *)
  R15: true,  // Enabled in Phase B+: Outbox & TypedCollections active
}

const MAX_NEW_FILE_LOC = 800

/**
 * Frozen allowlist of files permitted directly under `workbench-node/src/`.
 * Shrinks from 22 -> 8 stable root files as Phase C migrates the 14 legacy business files.
 */
const ROOT_LEGACY_ALLOWLIST = new Set([
  // 8 permanent root entrypoints / contracts / engine / preloads / ambient types (0 legacy business files!)
  'cli.ts',
  'client.ts',
  'desktop.ts',
  'js-yaml.d.ts',
  'menu-bar-preload.cts',
  'protocol.ts',
  'store.ts',
  'workbench-navigation-preload.cts',
])

const LEGACY_ROOT_OWNERS = new Map()

/**
 * R14 File Size Ratchet (only-shrink ceilings for existing >=800 LOC files).
 */
const FILE_SIZE_RATCHET = new Map([
  // 20 existing >=800 LOC files on frozen only-shrink ratchet (0 Phase C split targets remaining!)
  ['contexts/bot-cognition/application/conversational-setup-service.ts', 2236],
  ['contexts/agent-runtime/pi/pi-runtime.ts', 2049],
  ['contexts/agent-runtime/pi/pi-manager.ts', 1841],
  ['contexts/spec-governance/infrastructure/workbench.ts', 1763],
  ['contexts/spec-governance/application/spec-clauses-service.ts', 1722],
  ['contexts/agent-runtime/dsh/dsh-acp.ts', 1692],
  ['store.ts', 1680],
  ['contexts/execution-sandbox/domain/gui-control-policy.ts', 1625],
  ['contexts/execution-sandbox/infrastructure/scoped-verifier.ts', 1373],
  ['contexts/agent-runtime/shared/edit-server.ts', 1372],
  ['contexts/execution-sandbox/infrastructure/cua-client.ts', 1165],
  ['contexts/bot-cognition/application/local-bot-trace.ts', 975],
  ['contexts/delivery-autonomy/infrastructure/bot-coordinator-mandate.ts', 970],
  ['contexts/delivery-autonomy/infrastructure/unified-queue.ts', 964],
  ['contexts/execution-sandbox/worktree/delivery-worktree.ts', 922],
  ['contexts/spec-governance/domain/spec-clauses-parser.ts', 878],
  ['contexts/bot-cognition/infrastructure/bot-memory-facts.ts', 843],
  ['entrypoints/progress-pilot/progress-pilot.ts', 840],
  ['contexts/delivery-autonomy/infrastructure/bot-l1-draft.ts', 827],
  ['contexts/spec-governance/application/spec-portfolio-analysis.ts', 806],
])

const RAW_EXT_METHODS = new Set([
  'extensionRows',
  'extensionById',
  'writeExtension',
  'saveExtension',
  'deleteExtension',
])

const PRIVATE_MEMORY_KINDS = new Set([
  'botMemoryJournal',
  'botMemorySuppression',
  'botMemoryTidyPlan',
  'botEpisodicLog',
  'botProjectFact',
  'botProjectFactJournal',
  'botHandoffDraft',
  'botDistillRun',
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

function resolveImportPath(fromFile, specifier) {
  if (!specifier.startsWith('.')) return specifier
  const resolvedBase = resolve(fromFile, '..', specifier.replace(/\.js$/, '.ts').replace(/\.cjs$/, '.cts'))
  const rel = relative(srcDir, resolvedBase).replace(/\\/g, '/')
  if (existsSync(join(srcDir, rel))) return rel
  const indexRel = `${rel.replace(/\.ts$/, '')}/index.ts`
  if (existsSync(join(srcDir, indexRel))) return indexRel
  return rel
}

function countLines(source) {
  if (!source) return 0
  let count = 0
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) count += 1
  }
  return count
}

function parseModuleAst(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS)
  const staticEdges = []
  const localExports = []
  const dynamicImports = []
  const constStrings = new Map()
  const extCalls = []
  const exportedClasses = []
  const identifierRefs = new Set()
  const bodyIdentifierRefs = new Set()
  const callNames = []
  let hasStrictCall = false
  let hasBusEmitCall = false
  let hasPublishNowCall = false
  let hasProcessPlatformOrArch = false
  let hasCtxStoreRef = false
  let hasWorkbenchStoreRef = false
  let hasHostLiteralBranch = false

  function visit(node, inImportOrExport = false) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const isTypeOnly = Boolean(node.importClause?.isTypeOnly)
      const importedNames = []
      const ic = node.importClause
      if (ic?.name) importedNames.push({ name: ic.name.text, isTypeOnly })
      if (ic?.namedBindings) {
        if (ts.isNamespaceImport(ic.namedBindings)) {
          importedNames.push({ name: ic.namedBindings.name.text, isTypeOnly })
        } else if (ts.isNamedImports(ic.namedBindings)) {
          for (const el of ic.namedBindings.elements) {
            importedNames.push({ name: el.name.text, isTypeOnly: Boolean(isTypeOnly || el.isTypeOnly) })
          }
        }
      }
      staticEdges.push({
        kind: 'import',
        specifier: node.moduleSpecifier.text,
        isTypeOnly,
        isStar: false,
        exportedNames: [],
        importedNames,
      })
      ts.forEachChild(node, child => visit(child, true))
      return
    } else if (ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : null
      const isStar = !node.exportClause
      const exportedNames = []
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          exportedNames.push({
            name: el.name.text,
            localName: (el.propertyName ?? el.name).text,
            isTypeOnly: Boolean(el.isTypeOnly || node.isTypeOnly),
          })
        }
      }
      if (spec) {
        staticEdges.push({
          kind: 'export',
          specifier: spec,
          isTypeOnly: Boolean(node.isTypeOnly),
          isStar,
          exportedNames,
          importedNames: [],
        })
      } else if (exportedNames.length > 0) {
        localExports.push(...exportedNames)
      }
      ts.forEachChild(node, child => visit(child, true))
      return
    } else if (ts.isVariableStatement(node)) {
      const isExported = Boolean(node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
      if (isExported) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            localExports.push({ name: decl.name.text, localName: decl.name.text, isTypeOnly: false })
          }
        }
      }
    } else if (ts.isClassDeclaration(node) && node.name) {
      const isExported = Boolean(node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
      if (isExported) exportedClasses.push(node.name.text)
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (ts.isStringLiteralLike(node.initializer)) {
        constStrings.set(node.name.text, node.initializer.text)
      } else if (ts.isAsExpression(node.initializer) && ts.isStringLiteralLike(node.initializer.expression)) {
        constStrings.set(node.name.text, node.initializer.expression.text)
      }
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length >= 1) {
        const arg0 = node.arguments[0]
        if (ts.isStringLiteralLike(arg0)) dynamicImports.push(arg0.text)
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const methodName = node.expression.name.text
        callNames.push(methodName)
        if (methodName === 'strict' && node.arguments.length === 0) hasStrictCall = true
        if (methodName === 'strictObject') hasStrictCall = true
        if (methodName === 'emit' && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'bus') {
          hasBusEmitCall = true
        }
        if (
          methodName === 'emit' &&
          ts.isPropertyAccessExpression(node.expression.expression) &&
          node.expression.expression.name.text === 'bus'
        ) {
          hasBusEmitCall = true
        }
        if (methodName === 'publishNow') hasPublishNowCall = true
        if (RAW_EXT_METHODS.has(methodName)) {
          const arg0 = node.arguments[0]
          let kindLiteral = null
          let kindIdentifier = null
          if (arg0 && ts.isStringLiteralLike(arg0)) {
            kindLiteral = arg0.text
          } else if (arg0 && ts.isIdentifier(arg0)) {
            kindIdentifier = arg0.text
          }
          extCalls.push({ method: methodName, kindLiteral, kindIdentifier })
        }
      } else if (ts.isIdentifier(node.expression)) {
        const fnName = node.expression.text
        callNames.push(fnName)
        if (fnName === 'strictObject') hasStrictCall = true
      }
    } else if (ts.isPropertyAccessExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'process' &&
          (node.name.text === 'platform' || node.name.text === 'arch')) {
        hasProcessPlatformOrArch = true
      }
      if (ts.isIdentifier(node.expression) && node.expression.text === 'ctx' && node.name.text === 'store') {
        hasCtxStoreRef = true
      }
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind
      if (
        op === ts.SyntaxKind.EqualsEqualsToken ||
        op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken
      ) {
        const isHostId = (expr) =>
          (ts.isIdentifier(expr) && (expr.text === 'runtimeHost' || expr.text === 'host')) ||
          (ts.isPropertyAccessExpression(expr) && (expr.name.text === 'runtimeHost' || expr.name.text === 'host'))
        const isHostLit = (expr) => ts.isStringLiteralLike(expr) && (expr.text === 'pi' || expr.text === 'dsh')
        if ((isHostId(node.left) && isHostLit(node.right)) || (isHostId(node.right) && isHostLit(node.left))) {
          hasHostLiteralBranch = true
        }
      }
    } else if (ts.isIdentifier(node)) {
      identifierRefs.add(node.text)
      if (!inImportOrExport) bodyIdentifierRefs.add(node.text)
      if (node.text === 'WorkbenchStore') hasWorkbenchStoreRef = true
    }

    ts.forEachChild(node, child => visit(child, inImportOrExport))
  }

  visit(sf)
  return {
    staticEdges,
    localExports,
    dynamicImports,
    constStrings,
    extCalls,
    exportedClasses,
    identifierRefs,
    bodyIdentifierRefs,
    callNames,
    hasStrictCall,
    hasBusEmitCall,
    hasPublishNowCall,
    hasProcessPlatformOrArch,
    hasCtxStoreRef,
    hasWorkbenchStoreRef,
    hasHostLiteralBranch,
  }
}

const violations = []
function fail(file, rule, detail) {
  violations.push({ file: relative(rootDir, file).replace(/\\/g, '/'), rule, detail })
}

// Parse authoritative 93-kind ownership registry from kernel/storage/record-ownership.ts via AST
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
    if (RECORD_KIND_OWNERS.size < 93) {
      fail(ownershipFile, 'SINGLE_WRITER_STORE', `Expected at least 93 registered active record kinds, found ${RECORD_KIND_OWNERS.size}.`)
    }
  }
}

const allFiles = walkTs(srcDir)
const graph = new Map()
const fileByRel = new Map()
const parsedByRel = new Map()

for (const file of allFiles) {
  const rel = relative(srcDir, file).replace(/\\/g, '/')
  fileByRel.set(rel, file)
  const source = readFileSync(file, 'utf8')
  const ast = parseModuleAst(file, source)
  parsedByRel.set(rel, { file, source, ast, loc: countLines(source) })

  const localTargets = []
  for (const edge of ast.staticEdges) {
    if (!edge.specifier.startsWith('.')) continue
    localTargets.push(resolveImportPath(file, edge.specifier))
  }
  graph.set(rel, localTargets)
}

for (const [rel, { file, source, ast, loc }] of parsedByRel.entries()) {
  const edges = ast.staticEdges
  const allSpecifiers = [
    ...edges.map(e => ({ specifier: e.specifier, isTypeOnly: e.isTypeOnly, isDynamic: false, isStar: e.isStar, exportedNames: e.exportedNames, kind: e.kind })),
    ...ast.dynamicImports.map(s => ({ specifier: s, isTypeOnly: false, isDynamic: true, isStar: false, exportedNames: [], kind: 'dynamic' })),
  ]

  // R14: FILE_SIZE_BUDGET — new files <= 800 LOC; existing >=800 LOC files locked in strictly-shrinking ratchet
  const ratchetCeiling = FILE_SIZE_RATCHET.get(rel)
  if (ratchetCeiling !== undefined) {
    if (loc > ratchetCeiling) {
      fail(file, 'FILE_SIZE_BUDGET', `File "${rel}" grew to ${loc} LOC, exceeding its ratchet ceiling of ${ratchetCeiling} LOC.`)
    }
  } else if (loc > MAX_NEW_FILE_LOC) {
    fail(file, 'FILE_SIZE_BUDGET', `File "${rel}" is ${loc} LOC, exceeding the hard ${MAX_NEW_FILE_LOC} LOC limit.`)
  }

  // R3: ROOT_FREEZE — forbid adding new business/source files directly under `workbench-node/src/`
  if (!rel.includes('/') && !ROOT_LEGACY_ALLOWLIST.has(rel)) {
    fail(file, 'ROOT_FREEZE', `New root source file "${rel}" is forbidden; place new modules under contexts/, kernel/, protocol/, transport/, or entrypoints/.`)
  }

  // R1: LEAF_BOUNDARY — protocol & client modules must remain server/storage-free
  if (rel === 'protocol.ts' || rel.startsWith('protocol/') || rel === 'client.ts' || rel === 'kernel/client.ts') {
    for (const imp of allSpecifiers) {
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
        target === 'entrypoints/server.ts' ||
        target === 'entrypoints/team-server.ts' ||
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
    // Dynamic lazy imports in cli.ts are restricted to controlled server/store entrypoints
    const allowedCliDynamic = new Set([
      'entrypoints/server.ts',
      'entrypoints/team-server.ts',
      'team/server.ts',
      'store.ts',
    ])
    for (const dynSpec of ast.dynamicImports) {
      const target = resolveImportPath(file, dynSpec)
      if (rel === 'cli.ts' && allowedCliDynamic.has(target)) continue
      fail(file, 'ENTRY_ISOLATION', `Entry module "${rel}" must not dynamically import "${dynSpec}".`)
    }
  }

  // R10, R11 & route isolation
  if (rel.startsWith('transport/http/routes/')) {
    if (ast.hasProcessPlatformOrArch) {
      fail(file, 'NO_ROUTE_PLATFORM_HARDCODE', `Route module "${rel}" must query CapabilityPolicy instead of process.platform/arch.`)
    }
    if (ast.hasStrictCall) {
      fail(file, 'WIRE_SCHEMA_POLICY', `Route module "${rel}" must use wireObject() or parseSecurityConstraintObject() instead of .strict()/strictObject().`)
    }
    if (ast.hasBusEmitCall) {
      fail(file, 'NO_MANUAL_ROUTE_BUS_EMIT', `Route module "${rel}" must not manually call bus.emit(); UnitOfWork publishes post-commit events automatically.`)
    }
    for (const imp of allSpecifiers) {
      if (imp.isTypeOnly) continue
      const target = resolveImportPath(file, imp.specifier)
      if (target === 'dsh-acp.ts' || target === 'pi-runtime.ts') {
        fail(file, 'NO_DIRECT_AGENT_HOST_IN_ROUTES', `Route module "${rel}" must access agent hosts through AgentRuntimeRegistry instead of "${imp.specifier}".`)
      }
    }
  }

  // R11: protocol/contracts/* must also obey WIRE_SCHEMA_POLICY
  if (rel.startsWith('protocol/contracts/')) {
    if (ast.hasStrictCall) {
      fail(file, 'WIRE_SCHEMA_POLICY', `Contract module "${rel}" must use wireObject() or parseSecurityConstraintObject() instead of .strict()/strictObject().`)
    }
  }

  // R11: High-sensitivity write entrypoints must wire bidirectional Fail-Closed gates from protocol/wire.ts
  if (
    rel === 'contexts/spec-governance/infrastructure/spec-edit.ts' ||
    rel === 'contexts/delivery-autonomy/application/bot-mandate-types.ts' ||
    rel === 'contexts/delivery-autonomy/infrastructure/bot-coordinator-mandate.ts' ||
    rel === 'contexts/delivery-autonomy/infrastructure/unified-queue.ts' ||
    rel === 'kernel/storage/local-recovery-disposal.ts' ||
    rel === 'kernel/storage/local-backup-maintenance.ts'
  ) {
    const importsWire = edges.some(e => resolveImportPath(file, e.specifier) === 'protocol/wire.ts')
    const hasParse = ast.callNames.includes('parseSecurityConstraintObject')
    const hasAssert = ast.callNames.includes('assertMandatorySecurityConstraints')
    if (!importsWire || !hasParse || !hasAssert) {
      fail(file, 'WIRE_SCHEMA_POLICY', `High-sensitivity write entrypoint "${rel}" must enforce parseSecurityConstraintObject() and assertMandatorySecurityConstraints() from protocol/wire.ts.`)
    }
  }

  // R9: NO_DIRECT_AGENT_HOST — entire codebase outside contexts/agent-runtime/ must use AgentExecutionPort
  if (!rel.startsWith('contexts/agent-runtime/')) {
    for (const imp of allSpecifiers) {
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
    if (ast.hasHostLiteralBranch) {
      fail(file, 'NO_DIRECT_AGENT_HOST', `Module "${rel}" must not branch on literal agent host ('pi'|'dsh'); delegate via AgentExecutionPort.`)
    }
  }
  if (rel.startsWith('contexts/agent-runtime/pi/')) {
    for (const imp of allSpecifiers) {
      const target = resolveImportPath(file, imp.specifier)
      if (target.startsWith('contexts/agent-runtime/dsh/')) {
        fail(file, 'NO_DIRECT_AGENT_HOST', `Pi adapter module "${rel}" must not import DSH module "${imp.specifier}"; share helpers via contexts/agent-runtime/shared/.`)
      }
    }
  }

  // R12: MEMORY_SOVEREIGNTY — team/forge & capability-tools isolation
  if (
    rel.startsWith('contexts/team-forge/') ||
    rel.startsWith('team/') ||
    rel === 'bot-team-bridge.ts' ||
    rel === 'mr-triage.ts'
  ) {
    for (const imp of allSpecifiers) {
      const target = resolveImportPath(file, imp.specifier)
      if (
        target === 'contexts/bot-cognition/infrastructure/bot-memory-facts.ts' ||
        target === 'contexts/bot-cognition/infrastructure/bot-episodic-log.ts' ||
        target === 'bot-memory-evolution.ts' ||
        target === 'contexts/bot-cognition/domain/bot-memory-security.ts' ||
        target === 'contexts/bot-cognition/application/bot-repo-facts.ts' ||
        target === 'bot-handoff.ts' ||
        target === 'bot-context-sync.ts' ||
        target.includes('bot-cognition/application/memory-context-compiler') ||
        target.includes('bot-cognition/infrastructure/')
      ) {
        fail(file, 'MEMORY_SOVEREIGNTY', `Team/Forge module "${rel}" must never import private memory module "${imp.specifier}".`)
      }
    }
    for (const kind of PRIVATE_MEMORY_KINDS) {
      if (source.includes(kind)) {
        fail(file, 'MEMORY_SOVEREIGNTY', `Team/Forge module "${rel}" must never reference private memory record kind "${kind}".`)
      }
    }
  }
  if (rel.startsWith('contexts/capability-tools/')) {
    for (const imp of allSpecifiers) {
      const target = resolveImportPath(file, imp.specifier)
      if (target === 'store.ts' || target === 'node:sqlite') {
        fail(file, 'SINGLE_WRITER_STORE', `Context "capability-tools" owns zero SQLite kinds and must not import "${imp.specifier}".`)
      }
      if (target.startsWith('contexts/bot-cognition/')) {
        fail(file, 'MEMORY_SOVEREIGNTY', `Context "capability-tools" must not reverse-import "bot-cognition" ("${imp.specifier}").`)
      }
      if (target.startsWith('contexts/execution-sandbox/')) {
        fail(file, 'MEMORY_SOVEREIGNTY', `Context "capability-tools" must not reverse-import "execution-sandbox" ("${imp.specifier}").`)
      }
    }
  }

  // R8: NO_RAW_STORE_IN_TRANSPORT
  if (rel.startsWith('transport/')) {
    for (const imp of allSpecifiers) {
      const target = resolveImportPath(file, imp.specifier)
      if (target === 'store.ts' || target === 'node:sqlite') {
        fail(file, 'NO_RAW_STORE_IN_TRANSPORT', `Transport module "${rel}" must not import "${imp.specifier}"; use typed context facades/repositories instead.`)
      }
    }
    if (ast.hasCtxStoreRef || ast.hasWorkbenchStoreRef) {
      fail(file, 'NO_RAW_STORE_IN_TRANSPORT', `Transport module "${rel}" must not reference raw WorkbenchStore or ctx.store.`)
    }
  }

  // R7: SINGLE_WRITER_STORE — enforce single-writer ownership across layered modules, contexts, AND legacy root files
  {
    const isRepositoryOrStorage =
      rel === 'store.ts' ||
      rel.startsWith('kernel/storage/') ||
      /^contexts\/[^/]+\/infrastructure\//.test(rel)
    const isProtectedLayered =
      rel.startsWith('runtime/') ||
      rel.startsWith('transport/') ||
      rel.startsWith('application/') ||
      rel.startsWith('kernel/ports/') ||
      /^contexts\/[^/]+\/(domain|application)\//.test(rel)

    if (isProtectedLayered && !isRepositoryOrStorage && ast.extCalls.length > 0) {
      fail(file, 'SINGLE_WRITER_STORE', `Module "${rel}" must use its owning bounded-context repository instead of raw store extension calls.`)
    }

    const ctxMatch = rel.match(/^contexts\/([^/]+)\//)
    const ownBc = ctxMatch ? ctxMatch[1] : (LEGACY_ROOT_OWNERS.get(rel) ?? null)
    if (ownBc) {
      for (const call of ast.extCalls) {
        const resolvedKind = call.kindLiteral ?? (call.kindIdentifier ? (ast.constStrings.get(call.kindIdentifier) ?? null) : null)
        if (!resolvedKind) continue
        const owner = RECORD_KIND_OWNERS.get(resolvedKind)
        if (!owner) {
          fail(file, 'SINGLE_WRITER_STORE', `Module "${rel}" accesses unregistered record kind "${resolvedKind}"; register it in kernel/storage/record-ownership.ts.`)
        } else if (owner !== ownBc) {
          // Legacy root files may read job/own cross-context references temporarily only where explicitly read-only;
          // block cross-context writes immediately even in legacy root files.
          const isWrite = call.method === 'writeExtension' || call.method === 'saveExtension' || call.method === 'deleteExtension'
          if (ctxMatch || isWrite) {
            fail(file, 'SINGLE_WRITER_STORE', `Context "${ownBc}" module "${rel}" must not directly ${isWrite ? 'write' : 'access'} record kind "${resolvedKind}" owned by "${owner}".`)
          }
        }
      }
    }
  }

  // R4: CONTEXT_BARREL_ONLY — static AND dynamic cross-context imports must target contexts/<bc>/index.ts
  {
    const ownContextMatch = rel.match(/^contexts\/([^/]+)\//)
    const ownContext = ownContextMatch ? ownContextMatch[1] : null
    for (const imp of allSpecifiers) {
      const target = resolveImportPath(file, imp.specifier)
      const targetContextMatch = target.match(/^contexts\/([^/]+)\/(.+)$/)
      if (!targetContextMatch) continue
      const [, targetContext, targetSubpath] = targetContextMatch
      if (targetContext !== ownContext && targetSubpath !== 'index.ts') {
        const isCompositionBootstrap =
          (rel === 'entrypoints/composition.ts' || rel === 'entrypoints/team-server.ts') &&
          targetSubpath === 'bootstrap.ts'
        if (!isCompositionBootstrap) {
          fail(file, 'CONTEXT_BARREL_ONLY', `Module "${rel}" must import bounded context "${targetContext}" via "contexts/${targetContext}/index.ts" instead of "${imp.specifier}".`)
        }
      }
    }
  }

  // R6: DOMAIN_PURITY — contexts/*/domain/** must have zero I/O, storage, transport, or concrete runtime imports
  if (/^contexts\/[^/]+\/domain\//.test(rel)) {
    for (const imp of allSpecifiers) {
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
        target.startsWith('transport/') ||
        target.startsWith('contexts/agent-runtime/')
      ) {
        fail(file, 'DOMAIN_PURITY', `Domain module "${rel}" must stay pure zero-I/O and must not import "${imp.specifier}".`)
      }
    }
  }

  // R13: NO_INFRA_BARREL_LEAK (active in Phase C)
  if (ACTIVE_PHASE_GATES.R13 && /^contexts\/[^/]+\/index\.ts$/.test(rel)) {
    const infraLocalBindings = new Map()
    for (const edge of edges) {
      if (edge.kind !== 'import' || edge.isTypeOnly) continue
      const target = resolveImportPath(file, edge.specifier)
      const isInfra =
        /^contexts\/[^/]+\/infrastructure\//.test(target) ||
        /^contexts\/agent-runtime\/(dsh|pi)\//.test(target)
      if (!isInfra) continue
      for (const bn of edge.importedNames ?? []) {
        if (!bn.isTypeOnly) infraLocalBindings.set(bn.name, edge.specifier)
      }
    }
    for (const en of ast.localExports) {
      if (!en.isTypeOnly && infraLocalBindings.has(en.localName)) {
        fail(file, 'NO_INFRA_BARREL_LEAK', `Context barrel "${rel}" must not transitively re-export runtime infrastructure symbol "${en.name}" from "${infraLocalBindings.get(en.localName)}".`)
      }
      if (!en.isTypeOnly && /_KIND$/.test(en.name)) {
        fail(file, 'NO_INFRA_BARREL_LEAK', `Context barrel "${rel}" must not leak internal storage constant "${en.name}".`)
      }
    }
    for (const edge of edges) {
      if (edge.kind !== 'export') continue
      if (edge.isStar) {
        fail(file, 'NO_INFRA_BARREL_LEAK', `Context barrel "${rel}" must not use "export *" from "${edge.specifier}".`)
        continue
      }
      const target = resolveImportPath(file, edge.specifier)
      const isBootstrap = /^contexts\/[^/]+\/bootstrap\.ts$/.test(target)
      if (isBootstrap) continue
      const isInfra =
        /^contexts\/[^/]+\/infrastructure\//.test(target) ||
        /^contexts\/agent-runtime\/(dsh|pi)\//.test(target)
      if (isInfra && !edge.isTypeOnly) {
        const hasValueExport = edge.exportedNames.some(en => !en.isTypeOnly)
        if (hasValueExport) {
          fail(file, 'NO_INFRA_BARREL_LEAK', `Context barrel "${rel}" must not export runtime infrastructure symbols from "${edge.specifier}".`)
        }
      }
      for (const en of edge.exportedNames) {
        if (!en.isTypeOnly && /_KIND$/.test(en.name)) {
          fail(file, 'NO_INFRA_BARREL_LEAK', `Context barrel "${rel}" must not leak internal storage constant "${en.name}".`)
        }
      }
    }
  }

  // R15: NO_DEAD_REPOSITORY_OR_UOW_BYPASS (active in Phase B+)
  if (ACTIVE_PHASE_GATES.R15) {
    if (ast.hasPublishNowCall && rel !== 'kernel/storage/unit-of-work.ts') {
      fail(file, 'NO_DEAD_REPOSITORY_OR_UOW_BYPASS', `Module "${rel}" must not call unitOfWork.publishNow(); emit domain events inside UnitOfWork.run().`)
    }
    const ALLOWED_BUS_EMIT_FILES = new Set([
      'kernel/storage/unit-of-work.ts',
      'entrypoints/server.ts',
      'entrypoints/composition.ts',
      'runtime/event-bus.ts',
      'contexts/agent-runtime/bootstrap.ts',
    ])
    if (ast.hasBusEmitCall && !ALLOWED_BUS_EMIT_FILES.has(rel)) {
      fail(file, 'NO_DEAD_REPOSITORY_OR_UOW_BYPASS', `Module "${rel}" must not call bus.emit() directly outside the Outbox/transport whitelist; emit domain events via UnitOfWork.`)
    }
  }
}

// R15 dead-repository scan across contexts/*/infrastructure/** and kernel/storage/**
if (ACTIVE_PHASE_GATES.R15) {
  for (const [rel, { file, ast }] of parsedByRel.entries()) {
    const isRepoFile =
      /^contexts\/[^/]+\/infrastructure\//.test(rel) ||
      /^kernel\/storage\//.test(rel)
    if (!isRepoFile) continue
    for (const cls of ast.exportedClasses) {
      if (!cls.endsWith('Repository')) continue
      const portAlias = cls.replace(/Repository$/, 'Port')
      let businessCallers = 0
      for (const [otherRel, other] of parsedByRel.entries()) {
        if (otherRel === rel) continue
        if (/^contexts\/[^/]+\/(index|bootstrap)\.ts$/.test(otherRel)) continue
        if (otherRel === 'entrypoints/composition.ts' || otherRel === 'transport/http/context.ts') continue
        if (other.ast.bodyIdentifierRefs.has(cls) || other.ast.bodyIdentifierRefs.has(portAlias)) {
          businessCallers += 1
          break
        }
      }
      if (businessCallers === 0) {
        fail(file, 'NO_DEAD_REPOSITORY_OR_UOW_BYPASS', `Exported repository "${cls}" has 0 business callers outside composition/bootstrap/index/context.`)
      }
    }
  }
}

// R5: NO_CIRCULAR_IMPORTS — global DFS cycle detection across all static import/re-export edges
{
  const state = new Map()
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

const activeSummary = [
  'R1-R12(AST)',
  'R14(ratchet)',
  ...(ACTIVE_PHASE_GATES.R15 ? ['R15'] : []),
  ...(ACTIVE_PHASE_GATES.R13 ? ['R13'] : []),
].join('+')
console.log(`[check:arch] OK (${allFiles.length} files verified, 0 violations, gates=${activeSummary})`)
