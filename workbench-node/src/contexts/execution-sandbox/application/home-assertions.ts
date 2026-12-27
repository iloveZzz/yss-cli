import { sha256 } from '../../../protocol.js'

// Only concrete assertions in this case body get a stable locator. Finding a
// reference in a test name alone is never sufficient to prove an expectation.
export type Assertion = { id:string; line:number }
export function assertionLocations(path:string, text:string, start:number, end:number) {
  if (start<0 || end<=start) return []
  const body=text.slice(start,end)
  const first=text.slice(0,start).split('\n').length
  const found:Assertion[]=[]
  const lines=body.split('\n')
  let comment=false
  for (const [i,line] of lines.entries()) {
    if (comment || /^\s*\/\*/.test(line)) {
      comment=!line.includes('*/')
      continue
    }
    if (!/^\s*(?:await\s+)?(?:assert(?:\.\w+|\w*)|expect\w*)\s*\(/.test(line)) continue
    // A constant truth or a comparison of literals makes no observation.
    if (/\b(?:assert|assertTrue|assertFalse|assert\.ok|expect)\s*\(\s*(?:true|false|null|undefined|\d+)\s*[,)]/.test(line) ||
        /\bassert(?:\.\w+|\w*)\s*\(\s*(?:true|false|null|\d+|"[^"]*"|'[^']*')\s*,\s*(?:true|false|null|\d+|"[^"]*"|'[^']*')\s*\)/.test(line)) continue
    const n=first+i
    found.push({id:sha256(JSON.stringify([path,n,line])).slice(0,16),line:n})
    if (found.length===128) break
  }
  return found
}
export function scriptAssertions(file:string, source:string, name:string) {
  const start=source.indexOf(name)
  if (start<0 || source.indexOf(name,start+1)>=0 || !/\b(?:it|test)\s*\(\s*['"`]$/.test(source.slice(Math.max(0,start-60),start))) return []
  const body=source.slice(start).split(/\n\s*(?:\}\s*\)|(?:it|test)\s*\()/,1)[0]
  return assertionLocations(file,source,start,start+body.length)
}
