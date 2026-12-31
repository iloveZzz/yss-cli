import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { readLocal } from '../../../kernel/app-paths.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { sha256 } from '../../../protocol.js'

const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/)
const value = z.union([z.string().min(1).max(48), z.boolean(), z.int().min(-999999).max(999999)])
const fields = z.record(z.string().regex(/^[a-zA-Z]\w*(?:\.\*\.[a-zA-Z]\w*)?$/), z.union([value,z.array(value).max(12)]))
  .refine(o => Object.keys(o).length > 0 && Object.keys(o).length <= 8)
const profile = z.strictObject({
  format:z.literal('yss-local-service/1'),
  binding:z.string().regex(/^[a-f0-9]{64}$/),
  module:z.string().regex(/^[a-zA-Z][\w-]{0,100}$/),
  namespace:z.array(name).min(1).max(8),
  repositories:z.array(z.string().regex(/^[a-zA-Z0-9][\w.-]{0,100}$/)).max(16).default([]),
  fixture:z.string().regex(/^[a-f0-9]{64}$/),
  interaction:z.string().regex(/^[a-f0-9]{64}$/),
  endpoint:z.string().regex(/^\/api\/[\w-]+(?:\/[\w-]+){0,8}$/),
  auxiliary:z.array(fields).max(6).default([]),
  samples:z.array(z.strictObject({action:z.string().min(2).max(80),query:fields,response:fields})).min(1).max(12),
  summary:z.string().min(4).max(480),
})
export type ServiceProfile = z.infer<typeof profile> & { kind?:'private'; stamp:string; serverSource:string; webSource:string }
export type ServiceScope = {
  identity:string; spec:string; version:string; clause:string; projects:string[]
}

// Provisioned under the local owner's private Workbench data root, never from
// an evidence attachment, checkout or renderer. No executable path, shell
// command, connection string or host is accepted from a profile. The two
// native fixtures run only in their respective disposable test sandboxes.
export function serviceProfile(directory:string, scope:ServiceScope):ServiceProfile | undefined {
  if (process.platform !== 'darwin' || scope.projects.length !== 2) return
  const binding = sha256(JSON.stringify([scope.identity,scope.spec,scope.version,scope.clause,scope.projects]))
  const parent = join(directory,'service-providers')
  const root = join(parent,binding)
  try {
    for (const path of [parent,root]) {
      const m = lstatSync(path)
      if (!m.isDirectory() || m.uid !== process.getuid?.() || m.mode & 0o077 || realpathSync(path)!==path) return
    }
    const read = (file:string) => readLocal(join(root,file),128*1024,{privateFile:true}).toString('utf8')
    const raw = read('profile.json')
    const config = profile.parse(JSON.parse(raw))
    if (config.binding!==binding || !scanManagedContent('本机复验配置',raw).clean ||
        new Set(config.samples.map(step=>step.action)).size!==config.samples.length) return
    const serverSource=read('ServiceFixtureTest.java'), webSource=read('interaction.test.ts')
    if (sha256(serverSource)!==config.fixture || sha256(webSource)!==config.interaction) return
    return {...config, serverSource, webSource, stamp:sha256(raw)}
  } catch { return }
}

export type ServicePhase = 'preparing' | 'database' | 'server' | 'interaction' | 'cleanup'
export class ServiceProblem extends Error {}
