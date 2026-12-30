import { DOMParser } from '@xmldom/xmldom'

export const qualified = /^[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*$/u

export function xmlRoot(body: string) {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body) || body.split('<', 16001).length > 16000) throw new RangeError()
  let invalid = false
  const doc = new DOMParser({ errorHandler() { invalid = true } }).parseFromString(body, 'application/xml')
  const root = doc.documentElement
  if (invalid || !root) throw new RangeError()
  return root
}

// For external service calls require a direct dependency of the *calling*
// Maven module. A jar name alone must not excuse a missing local class.
export function hasLibrary(bytes: Buffer, group: string, artifact: string) {
  const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const root = xmlRoot(body)
  const child = (el: Element, name: string) => Array.from(el.getElementsByTagName(name)).find(n => n.parentNode === el)
  const owner = child(root, 'groupId') ?? child(child(root, 'parent') ?? root, 'groupId')
  const local = owner?.textContent?.trim()
  if (root.tagName !== 'project' || !local || !qualified.test(local) ||
      local === group || group.startsWith(local + '.') || local.startsWith(group + '.')) return false
  const list = child(root, 'dependencies')
  return !!list && Array.from(list.getElementsByTagName('dependency')).some(d => d.parentNode === list &&
    child(d, 'groupId')?.textContent?.trim() === group && child(d, 'artifactId')?.textContent?.trim() === artifact &&
    ['compile', 'runtime'].includes(child(d, 'scope')?.textContent?.trim() ?? 'compile'))
}
