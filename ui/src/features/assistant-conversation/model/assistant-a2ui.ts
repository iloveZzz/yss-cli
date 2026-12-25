import {structuredFields, type StructuredField} from '@yss/protocol/structured-fields'
import {
  CreateSurfaceMessageSchema,
  UpdateComponentsMessageSchema,
  UpdateDataModelMessageSchema,
} from '@a2ui/web_core/v1_0'

const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const maxFenceBytes = 32 * 1024
const maxMessages = 16
const maxComponents = 64
const maxComponentDepth = 8
const maxJsonDepth = 16
const maxJsonEntries = 256
const maxText = 4_000
const maxLabel = 160
const identifier = /^[_a-zA-Z0-9][-_a-zA-Z0-9.:]{0,63}$/
const reservedKeys = new Set(['__proto__', 'prototype', 'constructor'])

type RecordValue = Record<string, unknown>
type DynamicText = string | string[]
type TextVariant = 'heading' | 'body' | 'caption'
type ButtonVariant = 'default' | 'primary' | 'borderless'
type Action =
  | { kind: 'select'; label?: DynamicText; text?: DynamicText }
  | { kind: 'details'; text?: DynamicText }

type Definition =
  | { kind: 'Card' | 'Column' | 'Row'; children: string[] }
  | { kind: 'Divider' }
  | { kind:'YssForm'; fields:StructuredField[] }
  | { kind: 'Text'; text: DynamicText; variant: TextVariant }
  | { kind: 'Button'; child: string; action: Action; variant: ButtonVariant }

export type AssistantA2uiSelection = {
  id: string
  kind: 'select'
  buttonLabel: string
  optionLabel: string
  text: string
  variant: ButtonVariant
}

export type AssistantA2uiNode =
  | { id: string; kind: 'Card' | 'Column' | 'Row'; children: AssistantA2uiNode[] }
  | { id: string; kind: 'Divider' }
  | { id:string; kind:'YssForm'; fields:StructuredField[] }
  | { id: string; kind: 'Text'; text: string; caption: boolean; heading?: boolean }
  | { id: string; kind: 'details'; buttonLabel: string; text: string }
  | AssistantA2uiSelection

type AssistantA2uiSurface = {
  id: string
  root: AssistantA2uiNode
  options: ReadonlyMap<string, AssistantA2uiSelection>
}

type SurfaceData = {
  id: string
  model: RecordValue
  components: Map<string, Definition>
}

type ParseResult = { surface: AssistantA2uiSurface | null; invalidUpdate: boolean }

class IncompleteSurface extends Error {}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid A2UI message')
}

function hasOnlyKeys(value: RecordValue, keys: readonly string[]) {
  return Object.keys(value).every(key => keys.includes(key))
}

function validateJson(value: unknown, depth = 0) {
  requireValid(depth <= maxJsonDepth)
  if (Array.isArray(value)) {
    requireValid(value.length <= maxJsonEntries)
    for (const child of value) validateJson(child, depth + 1)
  } else if (isRecord(value)) {
    const entries = Object.entries(value)
    requireValid(entries.length <= maxJsonEntries)
    for (const [key, child] of entries) {
      requireValid(!reservedKeys.has(key))
      validateJson(child, depth + 1)
    }
  } else if (typeof value === 'number') {
    requireValid(Number.isFinite(value))
  }
}

function readId(value: unknown): string {
  requireValid(typeof value === 'string' && identifier.test(value) && !reservedKeys.has(value))
  return value
}

function readPointer(path: unknown): string[] {
  requireValid(typeof path === 'string' && path.startsWith('/') && path.length <= 256)
  if (path === '/') return []
  const tokens = path.slice(1).split('/')
  requireValid(tokens.length <= maxComponentDepth)
  return tokens.map(token => {
    requireValid(!/~(?![01])/.test(token))
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~')
    requireValid(!reservedKeys.has(key))
    return key
  })
}

function readText(value: unknown): DynamicText {
  if (typeof value === 'string') {
    requireValid(value.length <= maxText)
    return value
  }
  if (isRecord(value)) {
    if (hasOnlyKeys(value, ['@path'])) return readPointer(value['@path'])
    if (hasOnlyKeys(value, ['path']) && typeof value.path === 'string') return readPointer(value.path)
    if (hasOnlyKeys(value, ['literalString']) && typeof value.literalString === 'string') {
      requireValid(value.literalString.length <= maxText)
      return value.literalString
    }
  }
  throw new Error('Invalid A2UI text value')
}

function tryReadOptionalText(record: RecordValue, keys: readonly string[]): DynamicText | undefined {
  for (const key of keys) {
    if (!Object.hasOwn(record, key)) continue
    const raw = record[key]
    if (raw === undefined || raw === null) continue
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
    if (typeof raw === 'boolean') return String(raw)
    return readText(raw)
  }
  return undefined
}

function normalizeTextVariant(node: RecordValue): TextVariant {
  const raw = typeof node.variant === 'string'
    ? node.variant
    : typeof node.usageHint === 'string'
      ? node.usageHint
      : 'body'
  const lower = raw.trim().toLowerCase()
  if (lower === 'caption' || lower === 'subtitle' || lower === 'muted' || lower === 'helper') {
    return 'caption'
  }
  if (/^h[1-6]$/.test(lower) || lower === 'title' || lower === 'heading') {
    return 'heading'
  }
  return 'body'
}

function normalizeButtonVariant(node: RecordValue): ButtonVariant {
  const raw = typeof node.variant === 'string' ? node.variant.trim().toLowerCase() : ''
  if (raw === 'primary' || node.primary === true) return 'primary'
  if (raw === 'borderless' || raw === 'ghost' || raw === 'link' || raw === 'text') return 'borderless'
  return 'default'
}

function readAction(action: unknown): Action {
  if (action === undefined || action === null) {
    return { kind: 'select' }
  }
  requireValid(isRecord(action))
  const event = isRecord(action.event) ? action.event : action
  requireValid(isRecord(event))
  const nameRaw = typeof event.name === 'string' ? event.name.trim().toLowerCase() : 'select'
  const context: RecordValue = isRecord(event.context) ? event.context : {}

  if (nameRaw === 'details' || nameRaw === 'detail' || nameRaw === 'expand' || nameRaw === 'info') {
    const text = tryReadOptionalText(context, ['text', 'detail', 'details', 'content', 'message', 'description', 'body'])
    return { kind: 'details', text }
  }

  // Only allow safe local draft selection or detail disclosure; reject unknown external/network action intents.
  requireValid(nameRaw === 'select' || nameRaw === 'choose' || nameRaw === 'pick' || nameRaw === 'option' || nameRaw === 'submit')
  const label = tryReadOptionalText(context, ['label', 'title', 'option', 'optionLabel', 'name'])
  const text = tryReadOptionalText(context, ['text', 'value', 'prompt', 'message', 'draft', 'content'])
  return { kind: 'select', label, text }
}

function readChildrenList(node: RecordValue): string[] {
  if (Array.isArray(node.children)) {
    requireValid(node.children.length > 0 && node.children.length <= maxComponents)
    return node.children.map(readId)
  }
  if (isRecord(node.children) && Array.isArray(node.children.explicitList)) {
    const list = node.children.explicitList
    requireValid(list.length > 0 && list.length <= maxComponents)
    return list.map(readId)
  }
  if (typeof node.child === 'string') {
    return [readId(node.child)]
  }
  throw new Error('Invalid A2UI container children')
}

function readDefinition(node: RecordValue): Definition {
  requireValid(typeof node.component === 'string')
  switch (node.component) {
    case 'YssForm':
      requireValid(hasOnlyKeys(node,['id','component','fields','@catalogId']) &&
        (node['@catalogId']===undefined||node['@catalogId']==='urn:yss:a2ui:draft:v1'))
      return {kind:'YssForm',fields:structuredFields.parse(node.fields)}
    case 'Card':
      return { kind: 'Card', children: readChildrenList(node) }
    case 'Column':
      return { kind: 'Column', children: readChildrenList(node) }
    case 'Row':
      return { kind: 'Row', children: readChildrenList(node) }
    case 'Divider':
      return { kind: 'Divider' }
    case 'Text':
      return { kind: 'Text', text: readText(node.text), variant: normalizeTextVariant(node) }
    case 'Button':
      return {
        kind: 'Button',
        child: readId(node.child),
        action: readAction(node.action),
        variant: normalizeButtonVariant(node),
      }
    default:
      throw new Error('Unsupported A2UI component')
  }
}

function updateComponents(old: Map<string, Definition>, components: readonly RecordValue[]) {
  const next = new Map(old)
  const updated = new Set<string>()
  requireValid(components.length <= maxComponents)
  for (const node of components) {
    const id = readId(node.id)
    requireValid(!updated.has(id))
    updated.add(id)
    next.set(id, readDefinition(node))
  }
  requireValid(next.size <= maxComponents)
  return next
}

function getOwnValue(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    if (/^(0|[1-9][0-9]{0,2})$/.test(key)) return value[Number(key)]
    return undefined
  }
  if (isRecord(value) && Object.hasOwn(value, key)) return value[key]
  return undefined
}

function updateValue(old: unknown, tokens: string[], value: unknown): unknown {
  const [key, ...remaining] = tokens
  if (key === undefined) return value
  const next = updateValue(getOwnValue(old, key), remaining, value)
  if (Array.isArray(old)) {
    requireValid(/^(0|[1-9][0-9]{0,2})$/.test(key))
    const index = Number(key)
    requireValid(index <= old.length && index < maxJsonEntries)
    const updated = [...old]
    if (next === null) updated.splice(index, 1)
    else updated[index] = next
    return updated
  }
  requireValid(old === undefined || isRecord(old))
  const updated = { ...old }
  if (next === null) delete updated[key]
  else updated[key] = next
  requireValid(Object.keys(updated).length <= maxJsonEntries)
  return updated
}

// Legacy cards used ASCII punctuation and numeric prefixes. Validate a wire-only
// projection with the SDK. Keep original IDs for graph checks, selection and replay.
function validationPacket(packet: RecordValue) {
  if (!Object.hasOwn(packet, 'components')) return packet
  const nodes = packet.components
  requireValid(Array.isArray(nodes) && nodes.length <= maxComponents)
  const encode = (input: unknown) => {
    const id = readId(input)
    return id === 'root' ? id : 'id_' + id.replace(/[^a-zA-Z0-9]/g, ch => '_' + ch.charCodeAt(0).toString(16))
  }
  return { ...packet, components: nodes.map(node => {
    requireValid(isRecord(node))
    const mapped: RecordValue = { ...node, id: encode(node.id) }
    if (typeof node.child === 'string') mapped.child = encode(node.child)
    if (Array.isArray(node.children)) mapped.children = node.children.map(encode)
    else if (isRecord(node.children) && Array.isArray(node.children.explicitList)) {
      mapped.children = { ...node.children, explicitList: node.children.explicitList.map(encode) }
    }
    return mapped
  }) }
}

function applyMessage(previous: SurfaceData | null, message: unknown): SurfaceData {
  validateJson(message)
  requireValid(isRecord(message))
  const normalizedMessage: RecordValue = Object.hasOwn(message, 'version')
    ? message
    : { version: '1.0', ...message }

  if (Object.hasOwn(normalizedMessage, 'createSurface')) {
    requireValid(!previous)
    const rawCreate = normalizedMessage.createSurface
    requireValid(isRecord(rawCreate))
    const createPacket: RecordValue = {
      ...rawCreate,
      catalogId: typeof rawCreate.catalogId === 'string' ? rawCreate.catalogId : catalogId,
    }
    const { createSurface: packet } = CreateSurfaceMessageSchema.parse({
      ...normalizedMessage,
      createSurface: validationPacket(createPacket),
    })
    requireValid(packet.catalogId === catalogId && packet.sendDataModel !== true)
    return {
      id: readId(packet.surfaceId),
      model: packet.dataModel ?? {},
      components: updateComponents(new Map(), (createPacket.components ?? []) as RecordValue[]),
    }
  }
  requireValid(previous)
  if (Object.hasOwn(normalizedMessage, 'updateComponents')) {
    const update = normalizedMessage.updateComponents
    requireValid(isRecord(update))
    const { updateComponents: packet } = UpdateComponentsMessageSchema.parse({
      ...normalizedMessage, updateComponents: validationPacket(update),
    })
    requireValid(packet.surfaceId === previous.id)
    return { ...previous, components: updateComponents(previous.components, update.components as RecordValue[]) }
  }
  const { updateDataModel: packet } = UpdateDataModelMessageSchema.parse(normalizedMessage)
  requireValid(packet.surfaceId === previous.id && Object.hasOwn(packet, 'value'))
  const tokens = readPointer(packet.path ?? '/')
  const model = updateValue(previous.model, tokens, packet.value)
  requireValid(isRecord(model) || (!tokens.length && model === null))
  validateJson(model)
  return { ...previous, model: model ?? {} }
}

function validateComponentGraph(components: Map<string, Definition>) {
  const heights = new Map<string, number>()
  const visiting = new Set<string>()
  function height(id: string): number {
    const previousHeight = heights.get(id)
    if (previousHeight !== undefined) return previousHeight
    const definition = components.get(id)
    if (!definition) return 0
    requireValid(!visiting.has(id) && visiting.size < maxComponentDepth)
    visiting.add(id)
    let result = 1
    if (definition.kind === 'Card' || definition.kind === 'Column' || definition.kind === 'Row') {
      for (const child of definition.children) result = Math.max(result, height(child) + 1)
    } else if (definition.kind === 'Button') {
      const child = components.get(definition.child)
      requireValid(!child || child.kind === 'Text')
      result = height(definition.child) + 1
    }
    visiting.delete(id)
    requireValid(result <= maxComponentDepth)
    heights.set(id, result)
    return result
  }
  for (const id of components.keys()) height(id)
}

function findRootComponentId(components: Map<string, Definition>): string {
  if (components.has('root')) return 'root'
  const referenced = new Set<string>()
  for (const def of components.values()) {
    if (def.kind === 'Card' || def.kind === 'Column' || def.kind === 'Row') {
      for (const child of def.children) referenced.add(child)
    } else if (def.kind === 'Button') {
      referenced.add(def.child)
    }
  }
  for (const [id, def] of components.entries()) {
    if (!referenced.has(id) && (def.kind === 'Card' || def.kind === 'Column' || def.kind === 'Row')) {
      return id
    }
  }
  return 'root'
}

function projectSurface(data: SurfaceData): AssistantA2uiSurface {
  const options = new Map<string, AssistantA2uiSelection>()
  const rendered = new Set<string>()
  let renderedText = 0
  let readable = false
  let hasForm = false
  function resolve(value: DynamicText, limit: number, allowBlank = false): string {
    let resolved: unknown = value
    if (typeof value !== 'string') {
      resolved = value.reduce<unknown>(getOwnValue, data.model)
      if (resolved === undefined) throw new IncompleteSurface()
    }
    requireValid(typeof resolved === 'string' && resolved.length <= limit)
    const nonblank = Boolean(resolved.trim())
    requireValid(allowBlank || nonblank)
    readable ||= nonblank
    renderedText += resolved.length
    requireValid(renderedText <= maxFenceBytes)
    return resolved
  }

  function project(id: string, textLimit = maxText): AssistantA2uiNode {
    const definition = data.components.get(id)
    if (!definition) throw new IncompleteSurface()
    requireValid(!rendered.has(id))
    rendered.add(id)
    switch (definition.kind) {
      case 'Card':
      case 'Column':
      case 'Row':
        return { id, kind: definition.kind, children: definition.children.map(child => project(child)) }
      case 'YssForm':
        requireValid(!hasForm)
        hasForm=readable=true
        return {id,kind:'YssForm',fields:definition.fields}
      case 'Divider':
        return { id, kind: 'Divider' }
      case 'Text':
        return {
          id,
          kind: definition.kind,
          text: resolve(definition.text, textLimit, textLimit === maxText),
          caption: definition.variant === 'caption',
          heading: definition.variant === 'heading' || undefined,
        }
      case 'Button': {
        const child = project(definition.child, maxLabel)
        requireValid(child.kind === 'Text')
        const { action, variant } = definition
        if (action.kind === 'details') {
          const detailText = action.text !== undefined ? resolve(action.text, maxText) : child.text
          return { id, kind: action.kind, buttonLabel: child.text, text: detailText }
        }
        const optionLabel = action.label !== undefined ? resolve(action.label, maxLabel) : child.text
        const selectionText = action.text !== undefined ? resolve(action.text, maxText) : optionLabel
        const selection: AssistantA2uiSelection = {
          id,
          kind: action.kind,
          buttonLabel: child.text,
          optionLabel,
          text: selectionText,
          variant,
        }
        options.set(id, selection)
        return selection
      }
    }
  }

  const rootId = findRootComponentId(data.components)
  const root = project(rootId)
  requireValid(root.kind === 'Card' || root.kind === 'Column' || root.kind === 'Row')
  if (!readable) throw new IncompleteSurface()
  return { id: data.id, root, options }
}

/**
 * Parse A2UI fence content supporting both canonical JSON arrays (`[...]`)
 * and newline-delimited JSONL message streams (`{...}\n{...}`).
 */
function parseA2uiMessages(content: string): unknown[] | null {
  const trimmed = content.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (Array.isArray(parsed)) return parsed
    if (isRecord(parsed)) return [parsed]
    return null
  } catch {
    // Fall back to NDJSON / JSONL (one JSON message object per non-empty line).
  }
  const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.length || lines.length > maxMessages) return null
  const messages: unknown[] = []
  for (const line of lines) {
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isRecord(parsed)) return null
      messages.push(parsed)
    } catch {
      return null
    }
  }
  return messages
}

export function parseAssistantA2ui(content: string): ParseResult {
  if (content.length > maxFenceBytes || new TextEncoder().encode(content).length > maxFenceBytes) {
    return { surface: null, invalidUpdate: true }
  }
  const raw = parseA2uiMessages(content)
  if (!raw || !raw.length || raw.length > maxMessages || !isRecord(raw[0]) ||
    !Object.hasOwn(raw[0], 'createSurface')) return { surface: null, invalidUpdate: true }

  let data: SurfaceData | null = null
  let surface: AssistantA2uiSurface | null = null
  let invalidUpdate = true
  for (const message of raw) {
    try {
      const candidate = applyMessage(data, message)
      validateComponentGraph(candidate.components)
      try {
        surface = projectSurface(candidate)
        invalidUpdate = false
      } catch (error) {
        if (!(error instanceof IncompleteSurface)) throw error
        invalidUpdate = true
      }
      // A later message can supply missing children or bindings. An invalid packet leaves the preceding data intact.
      data = candidate
    } catch {
      invalidUpdate = true
    }
  }
  return { surface, invalidUpdate }
}

export function assistantA2uiText(content: string): string {
  const { surface } = parseAssistantA2ui(content)
  if (!surface) return ''
  const lines = new Set<string>()
  function collect(node: AssistantA2uiNode) {
    switch (node.kind) {
      case 'Card':
      case 'Column':
      case 'Row':
        node.children.forEach(collect)
        break
      case 'YssForm':
        node.fields.forEach(field=>lines.add(field.label))
        break
      case 'Divider':
        break
      case 'Text':
      case 'details':
        if (node.text.trim()) lines.add(node.text)
        break
      case 'select':
        lines.add(node.optionLabel)
        break
    }
  }
  collect(surface.root)
  return [...lines].join('\n')
}
