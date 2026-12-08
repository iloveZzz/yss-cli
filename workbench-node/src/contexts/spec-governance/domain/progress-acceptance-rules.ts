import type { ArchiveRule } from '../infrastructure/progress-archive-records.js'
import { sha256 } from '../../../protocol.js'

export function archiveAcceptanceId(value: string) {
  const id = /^AC-[A-Za-z0-9-]+/.exec(value.replace(/^[`*]+/, ''))?.[0]
  return id && id.length <= 51 && /[A-Za-z0-9]$/.test(id) ? id : undefined
}

function sourceDeclarations(source: string) {
  const declarations = new Map<string, string>()
  let fence: { marker: string; size: number } | undefined
  let inComment = false
  let acceptanceDepth: number | undefined
  let heading: string | undefined
  for (const raw of source.split(/\r?\n/)) {
    let line = raw.trim()
    if (inComment) {
      const end = line.indexOf('-->')
      if (end < 0) continue
      inComment = false
      line = line.slice(end + 3).trimStart()
    }
    const codeFence = /^(?:`{3,}|~{3,})/.exec(line)?.[0]
    if (codeFence) {
      if (fence) {
        if (codeFence[0] === fence.marker && codeFence.length >= fence.size && !line.slice(codeFence.length).trim()) fence = undefined
      } else fence = { marker: codeFence[0]!, size: codeFence.length }
      continue
    }
    if (fence) continue
    const comment = line.indexOf('<!--')
    if (comment >= 0) {
      inComment = !line.slice(comment + 4).includes('-->')
      line = line.slice(0, comment).trimEnd()
    }
    let declaration = ''
    const hashes = /^#+/.exec(line)?.[0]
    if (hashes) {
      declaration = line.slice(hashes.length).trim()
      if (/^(?:验收|业务验收|acceptance)/i.test(declaration)) acceptanceDepth = hashes.length
      else if (acceptanceDepth !== undefined && hashes.length <= acceptanceDepth) acceptanceDepth = undefined
      heading = archiveAcceptanceId(declaration)
    } else if (line.startsWith('|')) declaration = line.slice(1).split('|')[0]!.trim()
    else if (acceptanceDepth !== undefined) declaration = /^(?:[-*+] |\d+[.)] )(?:\[[ xX]\] )?(.*)$/.exec(line)?.[1] ?? ''
    const id = archiveAcceptanceId(declaration) ?? heading
    if (id && line) declarations.set(id, (declarations.get(id) ?? '') + line + '\n')
  }
  return declarations
}

export function archiveAcceptanceRules(source: string): Map<string, ArchiveRule> {
  return new Map([...sourceDeclarations(source)].map(([id, value]) => {
    const text = value.split(/(?<=[。；！？|\n])/u).filter(clause => !clause.trimStart().startsWith('另指定该项')).join('').toLowerCase()
    const required = /亲自签收|签收后才|签收后方|必须签收|待业务方签收|待负责人签收|业务签收后|by business sign-off|requires sign-?off|sign-off required/.test(text) ||
      (text.includes('签收') && /须由|必须由|需由|要求由/.test(text))
    const optional = /无需签收|无须签收|不要求签收|无需人工验收|sign-off is optional/.test(text)
    return [id, { fingerprint: sha256(JSON.stringify(value)), signoff: required && !optional }]
  }))
}
