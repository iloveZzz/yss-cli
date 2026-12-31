import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { writeFile } from 'node:fs/promises'
import { runHomeCommand } from './home-command.js'
import { identifier, validData, type Invocation, type Value } from './generated-program.js'

const run=promisify(execFile)
const arg=(v:Value,type:string)=>{
  if (!validData(v) || v===null || typeof v==='object') throw new Error('invalid literal')
  if (typeof v==='string') return 'new String(Base64.getDecoder().decode("'+Buffer.from(v).toString('base64')+'"),StandardCharsets.UTF_8)'
  return String(v)+(/^long$/i.test(type)?'L':/^double$/i.test(type)?'D':'')
}

// The Java source launcher compiles the production class on demand from
// this isolated source tree. It never loads project build plugins or tests.
export async function invokeJava(root:string,p:Invocation,tag:string,signal:AbortSignal,check:()=>Promise<void>) {
  if (!p.java || p.engine!=='java' || !p.java.owner.split('.').every(identifier) || !identifier(p.member)) return
  const java=(await run('/usr/libexec/java_home',['-v','25'],{timeout:8000,env:{PATH:'/usr/bin:/bin'}})).stdout.trim()
  if (!java.startsWith('/Library/Java/JavaVirtualMachines/')) return
  const dir=join(root,p.file.split('src/main/java/')[0],'src/main/java')
  const target=p.java.owner+'.'+p.member
  const rows=p.examples.map(({args},index)=>'  try{show('+target+'('+args.map((v,i)=>arg(v,p.java!.types[i])).join(',')+'));}'+
    'catch(Exception caught){System.out.println("'+tag+index+'!");}').join('\n')
  const body=`import java.nio.charset.StandardCharsets;
import java.util.Base64;
class WorkbenchObservation {
 static int seq=0;
 static void show(Object v) {
   String data=v instanceof String ? Base64.getEncoder().encodeToString(((String)v).getBytes(StandardCharsets.UTF_8)) : "";
   System.out.println("${tag}"+(seq++)+":"+(v instanceof String ? "s"+data : "v"+v));
 }
 public static void main(String[] args) {
${rows}
 }
}`
  const path=join(dir,'WorkbenchObservation.java')
  await writeFile(path,body,{flag:'wx',mode:0o600})
  const r=await runHomeCommand(root,['java','-XX:-UsePerfData','-Dfile.encoding=UTF-8','--source','25',path],
    signal,check,{observationOnly:true,testRunner:true,timeoutMs:35000,
      serviceFixture:{env:{JAVA_HOME:java},readOnly:[java],ports:[]}})
  if (r.code!==0 || r.truncated || r.reason || r.signal) return
  const stream=r.output.split(/\r?\n/).filter(v=>v.startsWith(tag))
  if (stream.length!==p.examples.length) return
  return stream.map((line,i)=>{
    if (!line.startsWith(tag+i+':')) return {fault:'exception'}
    const row=line.slice((tag+i+':').length)
    if (!row || row.length>5000) return {fault:'exception'}
    return {value:row.startsWith('s')?Buffer.from(row.slice(1),'base64').toString('utf8'):JSON.parse(row.slice(1))}
  })
}
