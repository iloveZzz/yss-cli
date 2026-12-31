import { lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { runHomeCommand } from './home-command.js'
import { ServiceProblem } from './service-profile.js'

export type RuntimePaths = { modules:string; repo:string; wrapper:string; java:string }
export type FixtureSetup = {
  api:string; paths:RuntimePaths; signal:AbortSignal; check:()=>Promise<void>
  channel:string; env:Record<string,string>; database:number; port:number; interactive?:boolean
}

// Offline Maven still checks the cache origin. Read only artifact origin
// names next to the project's parent POM and common build dependencies.
// Never load settings.xml, credentials, original mirror URLs or custom goals.
async function repositories(api:string,repo:string) {
  const root=await readFile(join(api,'pom.xml'),'utf8')
  const parent=/<parent>([\s\S]{0,2000}?)<\/parent>/.exec(root)?.[1]
  const group=parent && /<groupId>([\w.-]+)<\/groupId>/.exec(parent)?.[1]
  const artifact=parent && /<artifactId>([\w.-]+)<\/artifactId>/.exec(parent)?.[1]
  const paths=['org/apache/maven/plugins/maven-compiler-plugin','org/apache/maven/plugins/maven-surefire-plugin',
    'org/springframework/boot/spring-boot','org/junit/jupiter/junit-jupiter']
  if (group && artifact && /^[\w-]+(?:\.[\w-]+)*$/.test(group) && /^[\w-]+$/.test(artifact))
    paths.unshift(group.replaceAll('.','/')+'/'+artifact)
  const ids=new Set<string>()
  for (const path of paths) {
    const dir=join(repo,path)
    if (await realpath(dir).catch(()=>'')!==dir) continue
    const versions=(await readdir(dir,{withFileTypes:true})).filter(d=>d.isDirectory()).slice(-48)
    const markers=await Promise.all(versions.map(async d=>{
      const file=join(dir,d.name,'_remote.repositories')
      const info=await lstat(file).catch(()=>undefined)
      if (!info?.isFile() || info.size>8192 || await realpath(file)!==file) return ''
      return readFile(file,'utf8')
    }))
    for (const marker of markers) for (const [,id] of marker.matchAll(/>([a-zA-Z0-9][\w.-]{0,100})=$/gm))
      if (id!=='central' && ids.size<32) ids.add(id)
  }
  return [...ids]
}

export async function offlineSettings(api:string,paths:RuntimePaths,origins?:string[]) {
  const ids=origins??await repositories(api,paths.repo)
  const sources=(tag:string)=>ids.map(id=>'<'+tag+'><id>'+id+'</id><url>file:///nonexistent</url>'+
    '<snapshots><enabled>true</enabled></snapshots></'+tag+'>').join('')
  await writeFile(join(api,'yss-offline.xml'),'<settings><offline>true</offline><profiles><profile><id>offline</id>'+
    '<repositories>'+sources('repository')+'</repositories><pluginRepositories>'+sources('pluginRepository')+
    '</pluginRepositories></profile></profiles><activeProfiles><activeProfile>offline</activeProfile></activeProfiles></settings>',
    {flag:'wx',mode:0o600})
}

export function startMaven(setup:FixtureSetup,module:string,test:string,client?:number) {
  const {api,paths,channel,env,port,database,signal,check}=setup
  if (module && !/^[a-zA-Z][\w-]{0,100}$/.test(module) ||
      !/^(?:[a-zA-Z]\w*\.)*[a-zA-Z]\w*#[a-zA-Z]\w*$/.test(test))
    throw new ServiceProblem('真实服务用例的入口已经变化，正在重新核对。')
  return runHomeCommand(api,['./mvnw','-o','-B','-ntp','-s','yss-offline.xml',...(module?['-pl',module,'-am']:[]),
    '-Dmaven.repo.local='+paths.repo,'-Dtest='+test,'-Dsurefire.failIfNoSpecifiedTests=false',
    '-DskipTests=false','-Dmaven.test.skip=false','-DforkCount=0','test'],signal,check,{
    testRunner:true,timeoutMs:setup.interactive ? 55*60_000 : 210000,serviceFixture:{
      readOnly:[paths.repo,paths.wrapper,paths.java],ports:[...database?[database]:[],...client?[client]:[]],server:true,
      env:{...env,JAVA_HOME:paths.java,MAVEN_USER_HOME:join(homedir(),'.m2'),
        // A short-lived Maven/Spring VM should not size itself to the entire
        // workstation, particularly while background rechecks are running.
        JAVA_TOOL_OPTIONS:(setup.interactive?'-Xmx2g -XX:ActiveProcessorCount=4 -XX:TieredStopAtLevel=1 ':'')+
          '-Duser.home='+channel+' -Djava.io.tmpdir='+channel+' -Djansi.tmpdir='+channel,
        YSS_PROBE_DIR:channel,YSS_PROBE_PORT:String(port),SERVER_PORT:String(port),SERVER_ADDRESS:'127.0.0.1',
        SPRING_DATASOURCE_URL:env.YSS_TEST_JDBC_URL,SPRING_DATASOURCE_USERNAME:env.YSS_TEST_JDBC_USERNAME,
        SPRING_DATASOURCE_PASSWORD:env.YSS_TEST_JDBC_PASSWORD,
        SCRM_TEST_PG_ENABLED:'true',SCRM_TEST_PG_JDBC_URL:env.YSS_TEST_JDBC_URL,
        SCRM_TEST_PG_JDBC_USERNAME:env.YSS_TEST_JDBC_USERNAME,SCRM_TEST_PG_JDBC_PASSWORD:env.YSS_TEST_JDBC_PASSWORD},
    },
  })
}
