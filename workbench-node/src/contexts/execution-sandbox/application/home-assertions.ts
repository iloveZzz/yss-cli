import { sha256 } from '../../../protocol.js'

// Only concrete assertions in this case body get a stable locator. Finding a
// reference in a test name alone is never sufficient to prove an expectation.
export type Assertion = { id:string; line:number }
export function assertionLocations(path:string, text:string, start:number, end:number, syntax?:string) {
  if (start<0 || end<=start) return []
  const body=text.slice(start,end)
  const first=text.slice(0,start).split('\n').length
  const found:Assertion[]=[]
  const lines=body.split('\n')
  const visible=syntax?.split('\n')
  let comment=false, standalone=true
  for (const [i,line] of lines.entries()) {
    if (visible) {
      // An assertion on the line after an unbraced if, loop or lambda
      // belongs to that expression. Only accept a fresh statement.
      const allowed=standalone, code=visible[i].trimEnd()
      if (code) standalone=/[;{}]$/.test(code)
      if (!allowed) continue
    }
    if (!visible && (comment || /^\s*\/\*/.test(line))) {
      comment=!line.includes('*/')
      continue
    }
    if (!/^\s*(?:await\s+)?(?:assert(?:\.\w+|\w*)|expect\w*)\s*\(/.test(visible?.[i] ?? line)) continue
    // A constant truth or a comparison of literals makes no observation.
    if (/\b(?:assert|assertTrue|assertFalse|assert\.ok|expect)\s*\(\s*(?:true|false|null|undefined|\d+)\s*[,)]/.test(line) ||
        /\bassert(?:\.\w+|\w*)\s*\(\s*(?:true|false|null|\d+|"[^"]*"|'[^']*')\s*,\s*(?:true|false|null|\d+|"[^"]*"|'[^']*')\s*\)/.test(line)) continue
    const n=first+i
    found.push({id:sha256(JSON.stringify([path,n,line])).slice(0,16),line:n})
    if (found.length===128) break
  }
  return found
}
// Keep original offsets for receipt locators. Braces and assertions inside
// comments, strings and Java text blocks are data, not executable statements.
export function javaTestSource(source:string) {
  const blank = (text:string) => text.replace(/[^\r\n]/g,' ')
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"""(?:\\[\s\S]|"(?!"")|[^"\\])*"""|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/g
  // Descriptions of seeded data in comments do not replace a service.
  // Keep mock imports, beans, profiles and other string configuration.
  const marker = /\b(?:mock\w*|spy\w*|stub\w*|fake\w*|wiremock\w*|inmemory\w*|testdouble\w*)\b|模拟|桩数据/i
  let simulatedLiteral = false
  const code = source.replace(tokens, text => {
    if (!text.startsWith('/') && marker.test(text)) simulatedLiteral = true
    // Only keep the literal prefixes needed for the direct HTTP call check.
    const verb = /^"(?:(?:GET|POST|PUT|PATCH|DELETE)"|\/api\/)/.exec(text)?.[0] ?? ''
    return verb + blank(text.slice(verb.length))
  })
  function method(start:number) {
    const stack:number[]=[]
    const hidden:[number,number][]=[]
    for (let i=start;i<code.length;i++) {
      if (!stack.length && code[i]===';') break
      if (code[i]==='{') stack.push(i)
      if (code[i]!=='}') continue
      const open=stack.pop()
      if (open===undefined) break
      if (!stack.length) {
        const body=code.slice(start,i).split('')
        for (const [from,to] of hidden)
          for (let n=from;n<to;n++) if (code[n]!=='\n' && code[n]!=='\r') body[n-start]=' '
        return body.join('')
      }
      // Keep an unconditional top-level try/finally body, but not callbacks,
      // branches, error handlers or cleanup. Nested blocks remain masked.
      if (stack.length===1 && /[;{}]\s*try\s*$/.test(code.slice(Math.max(start,open-80),open)) &&
          /^\s*finally\s*\{/.test(code.slice(i+1,i+65))) continue
      if (stack.length<=2) hidden.push([open,i])
    }
    return ''
  }
  return {code,method,simulated:simulatedLiteral || marker.test(code)}
}

export function scriptAssertions(file:string, source:string, name:string) {
  const start=source.indexOf(name)
  if (start<0 || source.indexOf(name,start+1)>=0 || !/\b(?:it|test)\s*\(\s*['"`]$/.test(source.slice(Math.max(0,start-60),start))) return []
  const body=source.slice(start).split(/\n\s*(?:\}\s*\)|(?:it|test)\s*\()/,1)[0]
  return assertionLocations(file,source,start,start+body.length)
}
