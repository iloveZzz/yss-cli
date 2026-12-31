import { sha256 } from '../../../protocol.js'
import { safeText } from '../worktree/verification-sources.js'
import { assertionLocations, javaTestSource } from './home-assertions.js'
import { labels } from './scenario-script.js'

export type ServiceCase = {
  file:string; module:string; className:string; method:string; name:string; labels:string[]
  digest:string; assertions:number; postgres:boolean
}
export type NativeService = { kind:'native'; cases:ServiceCase[]; stamp:string }

// Merely printing a response beside a status assertion is insufficient.
// Check the unmasked method body for a business or persistence assertion.
function observesBusiness(body:string) {
  const statements=body.split(';')
  const readings=new Set<string>()
  const read=/\b(?:body|content|data|queryFor\w+|readTree|readValue)\s*\(/
  for (const value of statements) {
    const statement=value.replace(/\.(?:as|withFailMessage|describedAs)\s*\([^;]*?(?=\.\w+\s*\(|$)/g,'')
    const variable=/\b(?:var|[A-Za-z][\w<>., ]*)\s+(\w+)\s*=/.exec(statement)?.[1]
    if (variable && read.test(statement)) readings.add(variable)
    const assertion=/\bassert\w*\s*\(([^;]*)/.exec(statement)?.[1]
    if (!assertion || /\bstatusCode\s*\(/.test(assertion)) continue
    if (read.test(assertion) || assertion.match(/[A-Za-z_]\w*/g)?.some(name=>readings.has(name))) return true
  }
  return false
}

// Only JUnit methods in the checkout, with a real embedded server and HTTP
// client. Both discovery and the runner check this shape. A passing method
// without an actual business response never yields a service observation.
export function serviceCases(file:string,source:string):ServiceCase[] {
  const path=/^(?:([a-zA-Z][\w-]{0,100})\/)?src\/test\/java\/([a-zA-Z]\w*(?:\/\w+){0,10})\/([A-Za-z]\w*Tests?)\.java$/.exec(file)
  if (!path || !source.includes('RANDOM_PORT') || !source.includes('HttpClient')) return []
  const java=javaTestSource(source)
  const {code}=java
  if (java.simulated || /@(?:Disabled|MockBean|MockitoBean|Testcontainers)\b/.test(code) ||
      !/@SpringBootTest\s*\([^)]*\bRANDOM_PORT\b/.test(code) || !/\.send\s*\(/.test(code) ||
      !/\bimport\s+java\.net\.http\.HttpClient\s*;/.test(code) ||
      !/\bclass\s+(\w+)\b/.exec(code)?.[1] || /\bclass\s+(\w+)\b/.exec(code)?.[1]!==path[3] ||
      /\bpackage\s+([\w.]+)\s*;/.exec(code)?.[1]!==path[2].replaceAll('/','.')) return []
  const ports=[...source.matchAll(/@(?:Value\(\s*"\$\{local\.server\.port\}"\s*\)|LocalServerPort)\s+(?=(?:private\s+|protected\s+|public\s+)?(?:int|Integer)\s+\w+\s*;)/g)]
  if (ports.filter(m=>code[m.index]==='@').length!==1) return []
  const postgres=/\bSCRM_TEST_PG_ENABLED\b/.test(source)
  const result:ServiceCase[]=[]
  const digest=sha256(source)
  const methods=/((?:@(?:Test\b|DisplayName\s*\([^)]*\)|Tag\s*\([^)]*\))\s*)+)(?:public\s+)?void\s+([a-zA-Z]\w*)\s*\(\s*\)\s*(?:throws\s+[\w.,\s]+)?\{/g
  for (const match of code.matchAll(methods)) {
    if (!/@Test\b/.test(match[1])) continue
    const start=match.index+match[1].length
    const prefix=source.slice(match.index,start)
    const body=java.method(start)
    const assertions=assertionLocations(file,source,start,start+body.length,body)
    if (!assertions.length || !/\bassert\w*\s*\([^;]*\.statusCode\s*\(\)/.test(body) ||
        !observesBusiness(body)) continue
    const literal=(key:'Tag'|'DisplayName')=>{
      const tag=match[1].indexOf('@'+key)
      if (tag<0) return
      return /^@\w+\s*\(\s*"([^"\\\n\r]{1,200})"\s*\)/.exec(prefix.slice(tag))?.[1]
    }
    const method=match[2], name=literal('DisplayName')??method
    if (!safeText(name)) continue
    result.push({file,className:path[2].replaceAll('/','.')+'.'+path[3],module:path[1]??'',
      name,method,labels:labels([name,literal('Tag'),method.replaceAll('_','-')].join(' ')),
      digest,assertions:assertions.length,postgres})
  }
  return result
}
