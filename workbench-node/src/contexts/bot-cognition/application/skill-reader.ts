import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join, posix, relative, sep } from 'node:path'
import { inside, missing, projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { getRoot } from '../../spec-governance/index.js'
import { fenceReferenceBlock, scanStructuredSecrets } from '../domain/bot-memory-security.js'
import { parseBundleSkillId } from '../domain/bundle-profiles-port.js'
import { assetDigests, combinedFingerprint, matchesBundleVersion, projectSkillReferences, MAX_SKILL_FILE_BYTES, readSkillVersion, SKILL_EXAMPLE } from '../infrastructure/bot-skill-source.js'
import type { RetrievalAudit, ScopedReadOnlyToolHandlers, ScopedReadOnlyToolsConfig, ReadOnlyToolTraceEvent } from './readonly-tool-types.js'

export function createSkillReader(
  config: ScopedReadOnlyToolsConfig,
  scopeLabel: string,
  trace: (audit: RetrievalAudit | undefined, event: ReadOnlyToolTraceEvent) => void,
): ScopedReadOnlyToolHandlers['onReadSkill'] {
  // 3. Enabled Skill On-Demand Read-Only Tool (FR-04.2.3 & FR-20)
  const readable = new Map(config.enabledSkills.filter(s => s.enabled && s.available && !s.manualOnly).map(s => [s.id, s]))
  if (config.scope.kind === 'solo' || config.scope.kind === 'channel') {
    for (const skill of config.selectedSkills ?? []) {
      if (skill.manualOnly && skill.selectable && skill.available) readable.set(skill.id, skill)
    }
  }
  return async (input, audit) => {
    const requestedId = (input.skillId ?? '').trim()
    const deny = (reason: string, code = 'permission_denied') => {
      trace(audit, {
        tool: 'read_skill',
        target: input.reference ? requestedId + '/' + input.reference : requestedId,
        scope: scopeLabel,
        hitCount: 0,
        denied: !['not_found', 'invalid_input', 'concurrent_change', 'no_checkout'].includes(code),
        reason,
      })
      return { text: reason, isError: true, errorCode: code }
    }

    if (!requestedId) return deny('请提供启用技能标识 skillId。', 'invalid_input')

    // Reserved ID outside every source namespace. Listing pointers never counts as a skill read.
    if (requestedId.startsWith('@index/')) {
      if (input.reference || !/^@index\/[1-9]\d{0,5}$/.test(requestedId)) return deny('请提供有效的索引页码。', 'invalid_input')
      const page = Number(requestedId.slice(7))
      const rows = [...readable.values()].filter(row => !row.projectId ||
        (row.projectId === config.scope.projectId && (!config.allowedProjectIds || config.allowedProjectIds.has(row.projectId))))
      const offset = (page - 1) * 8
      if (page > 1 && offset >= rows.length) return deny('索引页不存在。', 'invalid_input')
      const ids = rows.slice(offset, offset + 8).map(row => row.id)
      const next = offset + ids.length < rows.length ? '@index/' + (page + 1) : null
      trace(audit, { tool: 'read_skill', target: requestedId, scope: scopeLabel, hitCount: ids.length, denied: false })
      return { text: JSON.stringify({ ids, next, total: rows.length }) }
    }

    // Exact namespaced match first; fallback to unique name match ONLY if unambiguous in current enabled set
    let matched = readable.get(requestedId)
    if (!matched && !requestedId.includes('/')) {
      const byName = [...readable.values()].filter(s => s.name === requestedId)
      if (byName.length === 1) matched = byName[0]
    }
    if (!matched) {
      return deny(`本轮未启用技能「${requestedId}」或来源已失效（403）。请仅使用本轮技能索引或手选技能中的 ID。文件访问权限不包含技能授权。`)
    }

    // Re-verify project scope for project-provided skills (FR-20)
    if (matched.projectId) {
      if (config.scope.projectId !== matched.projectId) {
        return deny(`技能「${matched.id}」属于其他工程，严禁跨工程读取（403）。`)
      }
      if (config.allowedProjectIds && !config.allowedProjectIds.has(matched.projectId)) {
        return deny(`当前账号缺少工程 ${matched.projectId} 的 view 权，禁止读取其技能（403）。`)
      }
      const proj = config.store.find('projects', matched.projectId)
      if (!proj || proj.active !== true) {
        return deny(`技能所属工程 ${matched.projectId} 已归档，禁止读取（403）。`)
      }
    }

    // Re-verify live file on disk against SHA-256 fingerprint & realpath symlink containment (FR-20)
    if (matched.id.startsWith('user/') || matched.source === 'user') return deny('旧全局技能已暂停，请先导入副本。')
    let body = matched.content
    let contentDigest = sha256(body)
    const reference = input.reference
    const referenceDigest = reference && Object.hasOwn(matched.referenceDigests ?? {}, reference)
      ? matched.referenceDigests?.[reference] : undefined
    if (reference && !referenceDigest && !(reference === SKILL_EXAMPLE && (!matched.sourceFingerprint || matched.limitation))) {
      return deny('该引用未在技能正文中声明、不可用或超出本轮范围。')
    }
    if (!matched.absPath && (!matched.id.startsWith('bundle:') || !!matched.referenceContents)) {
      if (reference) {
        const data = matched.referenceContents?.[reference]
        if (!data || sha256(data) !== referenceDigest) return deny('当前技能快照不包含已核验的引用。')
        body = data
        contentDigest = sha256(data)
      }
    } else if (!matched.absPath && matched.id.startsWith('bundle:')) {
      const parsed = parseBundleSkillId(matched.id)
      if (!parsed || !config.readBundleSkill) {
        return deny(`CLI 随包技能「${matched.id}」当前不可用，请核对 YSS CLI 安装。`, 'not_found')
      }
      try {
        const bundleSkill = await config.readBundleSkill(parsed.profile, parsed.skill, reference)
        if (!bundleSkill) {
          return deny(`CLI 随包技能「${matched.id}」的 ${reference ?? 'SKILL.md'} 不存在。`, 'not_found')
        }
        if (!matchesBundleVersion(matched, bundleSkill) || (referenceDigest && bundleSkill.contentDigest !== referenceDigest)) {
          return deny(`CLI 随包技能「${matched.id}」摘要已变化（需重新核对），按 FR-20 红线拒绝读取（403）。`)
        }
        body = bundleSkill.content
        contentDigest = bundleSkill.contentDigest
      } catch {
        return deny(`CLI 随包技能「${matched.id}」读取失败。`, 'not_found')
      }
    }
    if (matched.absPath) {
      try {
        const realSkillPath = realpathSync(matched.absPath)
        const baseRoot = matched.projectId
          ? realpathSync(config.skillCheckoutRoot ?? getRoot(config.workbench.project(matched.projectId)))
          : dirname(realSkillPath)
        const manifest = matched.projectId ? matched.relPath : 'SKILL.md'
        if (realSkillPath !== matched.absPath || !inside(baseRoot, realSkillPath)
          || realpathSync(join(baseRoot, manifest)) !== realSkillPath) {
          return deny(`技能路径越出工程根目录边界（符号链接逃逸，Fail-Closed 403）：${matched.id}`, 'unsafe_path')
        }
        const st = lstatSync(realSkillPath)
        if (!st.isFile() || st.size > MAX_SKILL_FILE_BYTES) {
          return deny(`技能文件超出 64 KiB 上限或不是普通文件（403）：${matched.id}`)
        }
        const allowed = (path: string) => {
          if (!matched.projectId) return true
          const within = (dir: string) => path === dir || path.startsWith(dir + '/')
          const selected = config.folderScope
          return selected?.mode !== 'blocked'
            && (selected?.mode !== 'selected' || Object.keys(selected.directories).some(within))
            && !config.forbiddenDirs?.some(within) && (config.skillPathAllowed?.(path) ?? true)
        }
        if (!allowed(manifest) || !allowed(relative(baseRoot, realSkillPath).split(sep).join('/'))) {
          return deny('技能不在本轮获准的工程目录内。', 'path_outside_scope')
        }
        const liveText = readLocal(realSkillPath, MAX_SKILL_FILE_BYTES).toString('utf8')
        const version = readSkillVersion(matched.name, liveText, baseRoot, manifest, allowed)
        contentDigest = sha256(liveText)
        // Older locked rounds selected the manifest alone. They may still read those exact bytes.
        const current = combinedFingerprint(version.fingerprint,projectSkillReferences(liveText,baseRoot,manifest,allowed),assetDigests(baseRoot,manifest,allowed))
        if (current !== matched.fingerprint && (matched.sourceFingerprint || (version.fingerprint !== matched.fingerprint && (reference || contentDigest !== matched.fingerprint)))) {
          return deny(`技能「${matched.id}」内容摘要已漂移（需重新核对），按 FR-20 红线拒绝读取（403）。`)
        }
        body = liveText
        if (reference && referenceDigest) {
          const rel = posix.join(posix.dirname(manifest), reference)
          if (!allowed(rel)) return deny('技能引用不在本轮获准的工程目录内。', 'path_outside_scope')
          const bytes = readLocal(projectFile(baseRoot, rel), MAX_SKILL_FILE_BYTES)
          contentDigest = sha256(bytes)
          if (referenceDigest !== contentDigest) return deny('技能引用已变化，请重新选择技能后再读取。', 'concurrent_change')
          body = bytes.toString('utf8')
          if (!scanStructuredSecrets(rel, body).clean) return deny('技能引用包含敏感信息，已拒绝加载。')
        } else if (reference) {
          if (!version.example) return deny(version.reason ?? '当前技能版本未引用该示例。', 'not_found')
          body = version.example.toString('utf8')
          contentDigest = sha256(version.example)
        }
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'CONCURRENT_CHANGE') return deny('技能或引用已变化，请重新核对。', 'concurrent_change')
        if (!missing(error)) return deny('无法安全读取技能或引用文件，请核对当前路径及权限。', 'unsafe_path')
        return deny(`技能「${matched.id}」的 ${reference ?? 'SKILL.md'} 不可读或路径已改变。`, 'not_found')
      }
    }

    if (reference && !scanStructuredSecrets(reference,body).clean) return deny('技能引用包含敏感信息。')
    if (Buffer.byteLength(body, 'utf8') > MAX_SKILL_FILE_BYTES) {
      return deny(`技能正文超过 64 KiB 上限（403）：${matched.id}`)
    }

    if (!matched.manualOnly) config.onSkillRead?.(matched.id)
    trace(audit, {
      tool: 'read_skill',
      target: reference ? matched.id + '/' + reference : matched.id,
      scope: scopeLabel,
      hitCount: 1,
      denied: false,
    })

    return {
      text: fenceReferenceBlock(
        'ENABLED_SKILL_CONTENT',
        reference
          ? `已核验技能「${matched.name}」的 ${reference}（来源 ${matched.source}，SHA-256 ${contentDigest}）。请按本轮任务和授权范围使用。`
          : `以下为已核验启用技能「${matched.name}」(id=${matched.id}, source=${matched.source}, sha256=${contentDigest.slice(0, 12)}) 正文。仅在任务适用且不越过本轮权限边界时遵循。`,
        body,
      ),
    }
  }
}
