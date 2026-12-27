import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256 } from '../../../protocol.js'
import { runHomeCommand } from './home-command.js'

// This reviewed wrapper starts a disposable, loopback-only PostgreSQL 18
// container from an existing local image, runs offline Maven, and removes
// its own random container and volume. A filename is not an execution grant.
const approved='0c26b6b918240f0f0e7d6a2766139210917aa9391a99b9c81b2614b22bdd0983'
export async function postgresEntry(root:string,module:string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(module)) return
  const path=module+'/src/test/python/run_postgresql_tests.py'
  const file=join(root,path)
  const meta=await lstat(file).catch(()=>undefined)
  if (!meta?.isFile() || meta.size>16384 || await realpath(file)!==file ||
      sha256(await readFile(file,'utf8'))!==approved) return
  return path
}

// Read, validate and run the same bytes. Python isolated mode excludes the
// working directory and user packages from import lookup. No shell expansion.
const invoke=String.raw`
import hashlib, os, pathlib, signal, subprocess, sys
script=pathlib.Path(sys.argv[1])
source=script.read_bytes()
if script.resolve()!=pathlib.Path.cwd()/script or hashlib.sha256(source).hexdigest()!=sys.argv[2]:
    sys.exit(125)
def interrupt(signum, frame):
    signal.signal(signal.SIGTERM,signal.SIG_IGN)
    raise SystemExit(130)
signal.signal(signal.SIGTERM,interrupt)
def inspect(*args):
    return subprocess.check_output(['docker',*args],stderr=subprocess.DEVNULL,timeout=8,text=True).strip()
def image():
    if not inspect('context','inspect','--format','{{.Endpoints.docker.Host}}').startswith('unix:///'):
        sys.exit(125)
    return inspect('image','inspect','--format','{{.Id}}','postgres:18-alpine')
if image()!=sys.argv[3]:
    sys.exit(125)
sys.argv=[str(script)]+sys.argv[4:]
exec(compile(source,str(script),'exec'),{'__name__':'__main__','__file__':str(script)})
`
const probe=String.raw`
import subprocess,sys
def inspect(*args):
    return subprocess.check_output(['docker',*args],stderr=subprocess.DEVNULL,timeout=8,text=True).strip()
if not inspect('context','inspect','--format','{{.Endpoints.docker.Host}}').startswith('unix:///'):
    sys.exit(125)
print(inspect('image','inspect','--format','{{.Id}}','postgres:18-alpine'))
`
export async function postgresImage(root:string, signal:AbortSignal, check:()=>Promise<void>) {
  const result=await runHomeCommand(root,['python3','-I','-B','-c',probe],signal,check,{testRunner:true,timeoutMs:20000})
  signal.throwIfAborted()
  const image=result.output.trim()
  if (result.code===0 && /^sha256:[a-f0-9]{64}$/.test(image)) return image
}
export function postgresInvocation(path:string,image:string,argv:string[]) {
  return ['python3','-I','-B','-c',invoke,path,approved,image,...argv.slice(3)]
}
