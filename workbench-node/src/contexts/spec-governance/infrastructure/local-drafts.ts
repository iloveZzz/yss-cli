import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { Workbench } from './workbench.js'

const kind = z.enum(['spec', 'question', 'stage', 'desktopPi'])
export const draftId = z.string().regex(/^[a-fA-F0-9]{32}$|^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/)
const listRequest = z.object({ targetType: kind.optional(), targetId: z.string().max(512).optional() }).strict()
const payload = z.record(z.string(), z.unknown())
const writeRequest = z.object({
  expectedRevision: z.int().min(0).max(Number.MAX_SAFE_INTEGER - 1), editorSessionId: identifier,
  targetType: kind, targetId: z.string().min(1).max(512), baseToken: z.string().max(256),
  base: payload, payload,
}).strict()

export class LocalDrafts {
  constructor(private readonly workbench: Workbench) {}

  list(input: unknown) {
    const { targetType, targetId } = listRequest.parse(input)
    return this.workbench.store.extensionRows('draft')
      .filter(draft => (!targetType || draft.targetType === targetType) && (!targetId || draft.targetId === targetId))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  }

  read(id: string) {
    return this.workbench.store.extensionById('draft', draftId.parse(id))
  }

  save(id: string, input: unknown) {
    const previous = this.read(id)
    const { expectedRevision, ...fields } = writeRequest.parse(input)
    if (fields.targetType === 'desktopPi') {
      if (!/^[a-f\d]{32}$/.test(id) || fields.targetId !== id || fields.editorSessionId !== id)
        throw new WorkbenchError('INVALID_INPUT', '桌面草稿身份不合法。')
    } else {
      const delimiter = fields.targetId.indexOf(':')
      if (fields.targetType !== 'spec' && (delimiter < 1 || delimiter === fields.targetId.length - 1))
        throw new WorkbenchError('INVALID_INPUT', '草稿编辑目标不完整。')
      this.workbench.spec(fields.targetType === 'spec' ? fields.targetId : fields.targetId.slice(0, delimiter))
    }
    if (previous && (previous.targetType !== fields.targetType || previous.targetId !== fields.targetId ||
        previous.editorSessionId !== fields.editorSessionId))
      throw new WorkbenchError('INVALID_INPUT', '草稿身份与原编辑目标不匹配。')
    if (previous?.revision === expectedRevision + 1 &&
        Object.entries(fields).every(([key, value]) => isDeepStrictEqual(previous[key], value))) {
      return previous
    }
    if ((previous?.revision ?? 0) !== expectedRevision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '草稿已更新，请选择最新版本。', 409)
    return this.workbench.store.saveExtension('draft', id, {
      id, ...fields, revision: expectedRevision + 1, updatedAt: new Date().toISOString(),
    })
  }

  remove(id: string, input: unknown) {
    const { expectedRevision } = z.object({ expectedRevision: z.int().nonnegative() }).strict().parse(input)
    const previous = this.read(id)
    if (previous && previous.revision !== expectedRevision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '草稿已更新，请重新核对。', 409)
    if (previous) this.workbench.store.deleteExtension('draft', id)
    return { deleted: true }
  }
}
