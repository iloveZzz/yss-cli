import { join } from 'node:path'
import { delegationTree as git } from '../../../execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import { digest, message, type Change, type ManagedWorktree as Tree } from './worktree-records.js'

export interface Contribution {
  tree:Tree
  title:string
  revision:string
  changes:Change[]
  previous?:Change[]
  selected:boolean
  authority:string
}
interface Composition {
  directory:string
  root:string
  head:string
  sources:Contribution[]
  recovery?:{head:string;changes:Change[]}
}
function merge(path:string,original:git.Image,sources:Contribution[],previous:boolean) {
  let composed = original
  const authors:string[] = []
  for (const source of sources) {
    const delta = (previous ? source.previous : source.changes)?.find(c=>c.path===path)
    if (!delta) continue
    authors.push(source.title)
    try { composed=git.mergeImage(path,delta.before,composed,delta.after) }
    catch (error) {git.refuse(authors.join('、')+' · '+path+' · '+message(error))}
  }
  return composed
}
function compose({directory,root,head,sources,recovery}:Composition) {
  const paths = new Set<string>()
  const aliases = new Map<string,string>()
  for (const {tree,changes,previous,selected} of sources) {
    if (git.verifyTarget(tree.binding,root)!==head) git.refuse('原工程提交已变化，请重做预览。')
    if (selected) {
      git.verifyTree(tree.binding,directory)
      if (tree.seal!==digest(git.changes(tree.binding))) git.refuse('候选结束后工作树已变化，请核对。')
    }
    for (const {path} of [...changes,...previous??[],...tree.applied??[]]) {
      const alias = path.normalize('NFC').toLowerCase()
      if (aliases.has(alias) && aliases.get(alias)!==path) git.refuse('存在路径别名，拒绝组合。')
      aliases.set(alias,path)
      paths.add(path)
    }
  }
  if (recovery) git.assertAncestor(root,recovery.head,head)
  const names = [...paths].sort()
  if (names.length>160) git.refuse('组合超过 160 个文件，请缩小选择。')
  git.assertUnstagedMany(root,names)
  const base = git.committedFiles(root,head,names)
  const contributions:Record<string,string[]> = Object.create(null)
  const full:Change[] = []
  const actual:Change[] = []
  for (const path of names) {
    const original = base.get(path) ?? null
    const disk = git.diskImage(root,path)
    const old = recovery?.changes.find(c=>c.path===path)
    const applied = sources.flatMap(s=>s.tree.applied?.filter(f=>f.path===path) ?? [])
    const expected = merge(path,original,sources,false)
    if (old) {
      if (!git.sameImage(expected,old.after) || (!git.sameImage(disk,old.before) && !git.sameImage(disk,old.after)))
        git.refuse('恢复时原文件含额外修改或组合已改变 · '+path)
    } else {
      const prior = merge(path,original,sources,true)
      if (!git.sameImage(disk,prior) || applied.some(a=>a.hash!==git.imageHash(disk)))
        git.refuse('同文件存在用户修改或无法证明共同贡献，暂停组合 · '+path)
      // A committed contribution cannot safely be subtracted from a new baseline.
      if (applied.length && git.sameImage(original,disk) && sources.some(s=>s.selected &&
        s.previous?.some(c=>c.path===path) && !s.changes.some(c=>c.path===path)) &&
        !sources.some(s=>s.changes.some(c=>c.path===path && git.sameImage(c.after,disk))))
        git.refuse('前次成果已并入目标提交，撤回需在新基线上核对 · '+path)
    }
    contributions[path]=sources.filter(s=>s.changes.some(c=>c.path===path)).map(s=>s.tree.id)
    full.push({path,before:original,after:expected})
    actual.push({path,before:disk,after:expected})
  }
  if (recovery && recovery.changes.some(c=>!paths.has(c.path))) git.refuse('恢复缺少原组合文件。')
  const serialized = JSON.stringify([actual,full])
  if (serialized.length>8*1024*1024 || !scanStructuredSecrets('combined',serialized).clean)
    git.refuse('组合含受保护内容或差异过大。')
  return {actual,full,contributions}
}
function examine(binding:git.TreeBinding,directory:string) {
  git.verifyTree(binding,directory)
  const changes=git.changes(binding)
  if (!scanStructuredSecrets('candidate',JSON.stringify(changes)).clean) git.refuse('候选包含敏感内容，保留现场。')
  return changes
}
function inspectFiles(binding:git.TreeBinding,root:string,head:string,files:Change[]) {
  const current = git.verifyTarget(binding,root)
  git.assertAncestor(root,head,current)
  const staged=new Set(git.stagedPaths(root,files.map(c=>c.path)))
  return files.map(({path,before,after})=>{
    if (staged.has(path)) return {path,status:'staged'}
    try {
      const value=git.diskImage(root,path)
      return {path,status:git.sameImage(value,after)?'applied':git.sameImage(value,before)?'missing':'conflict'}
    } catch {return {path,status:'unknown'}}
  })
}
function inspectInventory(binding:git.TreeBinding,directory:string) {
  git.verifyTree(binding,directory)
  return git.inventory(binding)
}
function materialize(binding:git.TreeBinding,directory:string,full:Change[]) {
  git.verifyTree(binding,directory)
  const dir=join(binding.root,binding.prefix)
  for (const change of full) {
    if (!git.sameImage(change.before,change.after)) git.writeChange(dir,change)
  }
  const source=validateTrial(binding,directory,full)
  return {source,...git.inventory(binding)}
}
function validateTrial(binding:git.TreeBinding,directory:string,full:Change[]) {
  git.verifyTree(binding,directory)
  const dir = join(binding.root,binding.prefix)
  const changes=git.changes(binding)
  if (full.some(c=>!git.sameImage(c.after,git.diskImage(dir,c.path))) ||
      changes.some(c=>!full.some(f=>f.path===c.path)))
    git.refuse('隔离验证目录有额外修改，请重新生成。')
  return digest(changes)
}
function guard(binding:git.TreeBinding,root:string,head:string,paths:string[]) {
  if (git.verifyTarget(binding,root)!==head) git.refuse('写回期间目标提交已变化。')
  git.assertUnstagedMany(root,paths)
}
function report(binding:git.TreeBinding,directory:string,file:string) {
  git.verifyTree(binding,directory)
  const dir=join(binding.root,binding.prefix)
  if (!git.isIgnoredReport(dir,file)) return git.refuse('请使用 Git 忽略的独立核验制品。')
  return git.diskImage(dir,file)
}
export const operations = {removeTrial:git.removeTree,report,compose,examine,guard,inspectFiles,inspectInventory,materialize,validateTrial}
