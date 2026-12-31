import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256 } from '../../../protocol.js'
import { type JourneyService } from './scenario-journey.js'
import { isolatedServer } from './service-native.js'
import { ServiceProblem } from './service-profile.js'

const stale='组件或服务的测试准备方式已变化，工作台将重新匹配。'
type Input=JourneyService['input']

// Reuse the project's real login helper, setup/teardown, migration, role
// assignments and fixtures. Only a private copy gets the coordinating test.
export function journeyServer(source:string,input:Input|{feature:'samples'},experience=false) {
  if (input.feature==='focus') {
    // The workbench seed registers the display field dynamically. The live
    // contact list also needs the field bound to its persisted name column.
    // The dashboard test adds shared and pooled rows to exercise restricted
    // field visibility. For a personal search create only the three owners'
    // examples, otherwise the permitted filter intersection loses the owner.
    const contacts=source.search(/jdbc\.update\(\s*"INSERT INTO t_crm_contact \(/)
    const next=source.indexOf('@Test',contacts)
    if (contacts<0 || next<=contacts || !source.slice(0,contacts).includes('seedConfigurations();')) throw new ServiceProblem(stale)
    source=source.slice(0,contacts)+'}\n\n    '+source.slice(next)
    source=source.replace('List.of(new FormConfiguration.TypeBinding(801L, true, 9001L))','List.of()')
    source=source.replace('seedConfigurations();',`jdbc.update("INSERT INTO t_cfg_field (id,tenant_id,owner_kind,field_key,name,data_type,system_flag,enabled,validation_config,access_config,storage_kind,binding_column,created_at,updated_at) VALUES (10002,10,'CONTACT','contactName','联系人姓名','TEXT',TRUE,TRUE,'{}','{}','CORE_COLUMN','name',now(),now())");
        seedConfigurations();`)
  }
  if (experience && input.feature==='focus') {
    // A dynamic optional name would be grouped under custom fields and
    // therefore missing from the list even with a correct search result.
    source=source.replace('new FieldDefinition(id, key, key, type, true, false, false, true, true, readableRoles,',
      'new FieldDefinition(id, key, java.util.Map.of("ownerStaffId","跟进人","contactName","联系人姓名","sourceId","来源").getOrDefault(key,key), type, true, key.equals("contactName"), key.equals("contactName"), true, true, readableRoles,')
  }
  if (experience) {
    // Keep the real permission checks and schema. The two simulated staff
    // accounts only exist inside this invocation's empty test database.
    if (input.feature==='retry') source=source.replace('List.of("followups.read", "reminders.deliveries.read",',
      'List.of("contacts.read", "workbench.read", "followups.read", "reminders.deliveries.read",')
    else source=source.replace('List.of("workbench.read", "contacts.read",',
      'List.of("contacts.edit", "contacts.owner_transfers", "contacts.shares.manage", "workbench.read", "contacts.read",')
  }
  const end=source.lastIndexOf('}')
  if (end<0 || source.slice(end+1).trim() || source.includes('yssObserveJourney')) throw new ServiceProblem(stale)
  let seed:string,finish='',identity='bearer(101L)'
  if (input.feature==='retry') {
    // Reuse the two-notice setup and the existing test identity factory.
    // Extract only the known statement block from this snapshot.
    const pair=/createReminder\((\d+), (\d+), 101\);\s*createReminder\((\d+), (\d+), 101\);\s*long first = publisher\.publishReminder\(10, \1, 101, logical\(\1, 101\)\)\.notificationId\(\);\s*long second = publisher\.publishReminder\(10, \3, 101, logical\(\3, 101\)\)\.notificationId\(\);/.exec(source)
    const setup=/var claims = new JWTClaimsSet\.Builder\(\)[\s\S]{1,700}?token\.sign\([^;]+\);/.exec(source)
    if (!pair || !setup || !setup[0].includes('subject(actor)')) throw new ServiceProblem(stale)
    seed=pair[0]+'\nString actor="101";\n'+setup[0]
    identity='token.serialize()'
    finish='var versions = jdbc.queryForList("SELECT row_version FROM t_msg_inbox_state ORDER BY id", Long.class);\n'+
      'var read = jdbc.queryForObject("SELECT COUNT(*) FROM t_msg_notification_recipient_rel WHERE read_at IS NOT NULL", Long.class);\n'+
      'var unfinished = jdbc.queryForObject("SELECT COUNT(*) FROM t_wf_reminder WHERE status=\'TRIGGERED\' AND completed_at IS NULL", Long.class);\n'+
      'java.util.Collections.sort(versions);\n'+
      'Files.writeString(dir.resolve("counts"), versions.toString()+","+read+","+unfinished);'
    if (experience) {
      // Reuse the fixture's own short-lived test identity factory.
      // A read history behind the two new reminders makes pagination
      // usable, while "mark this page" still selects exactly two rows.
      seed=`
        for (int i=1;i<=20;i++) {
            jdbc.update("INSERT INTO t_crm_followup (id,tenant_id,contact_id,author_staff_id,content,occurred_at,row_version,created_at,updated_at) VALUES (?,10,900,101,?,now(),0,now(),now())",960+i,"历史提醒"+i);
            createReminder(5100+i,960+i,101);
            publisher.publishReminder(10,5100+i,101,logical(5100+i,101));
        }
        jdbc.update("UPDATE t_msg_notification_recipient_rel SET read_at=now() WHERE tenant_id=10 AND staff_id=101");
        jdbc.update("UPDATE t_msg_inbox_state SET row_version=1 WHERE tenant_id=10 AND recipient_staff_id=101");
        `+pair[0]
      finish=''
      identity='yssDemoStaff("101")'
      source=source.slice(0,end)+'private String yssDemoStaff(String actor) throws Exception {\n'+
        setup[0]+'\nreturn token.serialize();\n}\n}'
    }
  } else if (input.feature==='samples') {
    seed=''
  } else if (input.feature==='unbound') {
    const [a,b,c]=input.names
    const variants=[input.word+'已关联',a,input.word+'已删除',input.word+'其他员工',c,b]
    seed='String[] names = '+JSON.stringify(variants).replace('[','{').replace(']','}')+';\n'+
      'jdbc.update("UPDATE t_wec_external_contact SET nickname=? WHERE id=1401",names[0]);\n'+
      'jdbc.update("UPDATE t_wec_external_contact SET nickname=? WHERE id=1402",names[1]);\n'+
      'for (int i=2;i<names.length;i++) {\n'+
      'jdbc.update("INSERT INTO t_wec_external_contact (id,tenant_id,external_userid,nickname,association_version,created_at,updated_at) VALUES (?,10,?,?,0,now(),now())", 1401+i,"sample-"+i,names[i]);\n'+
      'jdbc.update("INSERT INTO t_wec_staff_friend_rel (id,tenant_id,external_contact_id,staff_id,added_at,removed_by_customer_at,channel_tags,row_version,created_at,updated_at) VALUES (?,10,?,?,now(),?,\'[]\'::json,0,now(),now())", 1411+i,1401+i,i==3?102:101,i==2?new java.sql.Timestamp(System.currentTimeMillis()):null);\n'+
      '}'
  } else {
    const [a,b,c]=input.names.map(v=>JSON.stringify(v))
    seed=`jdbc.update("INSERT INTO t_cfg_form (id,tenant_id,owner_kind,object_type_id,name,enabled,layout_config,import_required,created_at,updated_at) VALUES (9001,10,'CONTACT',801,'默认联系人表单',TRUE,'{}',FALSE,now(),now()) ON CONFLICT (id) DO UPDATE SET object_type_id=801,owner_kind='CONTACT'");
`+ `jdbc.update("INSERT INTO t_crm_contact (id,tenant_id,contact_code,name,object_type_id,owner_staff_id,current_pool_id,source_code,source_name_snapshot,assigned_at,entered_pool_at,row_version,created_at,updated_at) VALUES "
        + "(901,10,'C901',?,801,101,NULL,'clinic','社区义诊',now(),NULL,0,now(),now()),"
        + "(907,10,'C907',?,801,101,NULL,'clinic','社区义诊',now(),NULL,0,now(),now()),"
        + "(902,10,'C902',?,801,101,NULL,'clinic','社区义诊',now(),NULL,0,now(),now())",${a},${b},${c});\n`+
      'jdbc.update("INSERT INTO t_crm_contact_focus_rel (tenant_id,staff_id,contact_id,created_at) VALUES (10,101,901,now()),(10,101,907,now())");'
  }
  if (experience && input.feature==='focus') {
    seed+=`
        for(int i=1;i<=52;i++) {
            jdbc.update("INSERT INTO t_crm_contact (id,tenant_id,contact_code,name,object_type_id,owner_staff_id,source_code,source_name_snapshot,assigned_at,row_version,created_at,updated_at) VALUES (?,10,?,?,801,101,'clinic','社区义诊',now(),0,now(),now())", 7000+i,"E"+i,"旧客"+i);
        }`
  }
  if (experience && input.feature!=='retry') seed+=`
        jdbc.update("INSERT INTO t_sys_staff_role_rel (id,tenant_id,staff_id,role_id,created_at,updated_at) VALUES (15002,10,102,301,now(),now()) ON CONFLICT DO NOTHING");`
  const other=input.feature==='retry'?'yssDemoStaff("102")':'bearer(102L)'
  const method=`
    @Test
    void yssObserveJourney() throws Exception {
        ${seed}
        var dir=java.nio.file.Path.of(System.getenv("YSS_PROBE_DIR"));
        Files.writeString(dir.resolve("identity"), ${identity});
        ${experience?'Files.writeString(dir.resolve("other"), '+other+');':''}
        Files.writeString(dir.resolve("ready"), Integer.toString(port));
        long until=System.nanoTime()+${experience?'3300_000_000_000L':'90_000_000_000L'};
        ${experience && input.feature==='retry'?'long renew=System.nanoTime();':''}
        while (!Files.exists(dir.resolve("finished"))) {
            if (System.nanoTime()>until) throw new IllegalStateException();
            ${experience && input.feature==='retry'?`if(System.nanoTime()-renew>120_000_000_000L) {
                for(String name : new String[]{"identity","other"}) {
                    var next=dir.resolve(name+".new");
                    Files.writeString(next, yssDemoStaff(name.equals("identity")?"101":"102"));
                    Files.move(next,dir.resolve(name),java.nio.file.StandardCopyOption.ATOMIC_MOVE,java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                }
                renew=System.nanoTime();
            }`:''}
            Thread.sleep(${experience?400:100});
        }
        ${finish}
    }
}`
  return isolatedServer(source.slice(0,source.lastIndexOf('}'))+method)
}

const interaction=`
import { httpClient as yssClient } from '@/api/transport'
import { readFileSync as yssRead } from 'node:fs'
import { setTimeout as yssWait } from 'node:timers/promises'
function liveSession() {
  yssClient.defaults.baseURL='http://127.0.0.1:'+process.env.YSS_TEST_HTTP
  yssClient.defaults.adapter='fetch'
  yssClient.defaults.headers.common['X-Yss-Probe']=process.env.YSS_TEST_NONCE
  return installApiSession({ getAccessToken:async()=>yssRead(process.env.YSS_TEST_IDENTITY!,'utf8'),expire:()=>{} })
}
async function until(ready:()=>boolean) {
  for (let i=0;i<360;i++) {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(25)
    await flushPromises()
    if (ready()) return
    await yssWait(30)
  }
  throw new Error('The observed page did not settle')
}
`

// Retain the project's component mount and real navigation. Remove stubbed
// API setup and the test bodies, then exercise the same UI against loopback.
function page(source:string,input:Input) {
  const first=source.search(/^\s*it(?:\.each)?\(/m)
  if (first<0) throw new ServiceProblem(stale)
  let helpers=source.slice(0,first)
  let exercise:string
  if (input.feature==='retry') {
    helpers=helpers.replace(/^vi\.mock\([\s\S]*?^\}\)\)$/m,'')
      .replace(/^const submit = vi\.mocked[^\n]+/m,'')
      .replace(/^\s*submit\.mockReset\(\)/m,'')
      .replace(/^beforeEach\([\s\S]*?^\}\)/m,`beforeEach(()=>{active.value=true;release=liveSession();user('101')})`)
    exercise=`
      const center=await setup()
      await until(()=>center.writableUnread.value.length===2 && !center.readBlocked.value)
      const [a,b]=center.writableUnread.value
      expect(a.category).toBe('REMINDER')
      await center.read([a])
      expect(center.readBlocked.value).toBe(true)
      expect(center.markReadCommand.pending.value).toBeTruthy()
      await center.retryRead()
      await until(()=>!center.readBlocked.value && center.writableUnread.value.length===1)
      expect(center.writableUnread.value[0].id).toBe(b.id)
      expect(center.markReadCommand.pending.value).toBeFalsy()
      expect(center.result.value.find(n=>n.id===a.id)?.readAt).toBeTruthy()
    `
  } else {
    const focused=input.feature==='focus'
    const sign=focused?'signInAs':'signIn'
    helpers=helpers.replace(/^\s*beforeEach\([\s\S]*?^\s*\}\)\s*(?=afterEach\()/m,`
      beforeEach(()=>{
        clearRemoteQueryCache()
        vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
        pinia=createPinia()
        uninstall=liveSession()
        ${sign}('101')
      })
      `)
    if (!focused) helpers=helpers.replace(/^const calls = .*$/m,'')
      .replace(/async function preview\(\)[\s\S]*?(?=async function openFull\()/,'')
    const keyword=JSON.stringify(input.word)
    const [a,b,c]=input.names.map(v=>JSON.stringify(v))
    exercise=`
      await launch()
      dashboard.drilldown({kind:'preview',preview:${focused?'focus':'spec'}})
      await until(()=>document.body.textContent!.includes(${a}) && document.body.textContent!.includes(${focused?b:c}))
      const input=document.querySelector<HTMLInputElement>('input[aria-label="在当前预览列表中搜索"]')!
      input.value=${keyword}
      input.dispatchEvent(new Event('input',{bubbles:true}))
      await vi.advanceTimersByTimeAsync(350)
      await until(()=>document.body.textContent!.includes(${a}) && !document.body.textContent!.includes(${focused?b:c}))
      await openFull()
    `
    if (focused) exercise+=`
      await until(()=>crm.contactPage?.query.listView==='FOCUS' && crm.contactPage.query.keyword===${keyword} &&
        !crm.loading && !remote.viewsLoading.value && crm.contactPage.total===1)
      expect(crm.contactPage?.query).toMatchObject({pageIndex:1,keyword:${keyword},listView:'FOCUS'})
      const owners=crm.contactPage?.query.ownerStaffIds
      if (owners!==undefined) expect(owners).toEqual(['101'])
      expect(remote.myContacts.value).toBe(true)
      expect(remote.listView.value).toBe('FOCUS')
      expect(panel.filters.value.keyword?.value).toBe(${keyword})
      ${helpers.includes('global = provideGlobalSearch(')?'expect(global.drafts.contacts).toBe('+keyword+')':''}
      const control=await contacts.loadRemoteContactPage({listView:'OWNED',ownerStaffIds:['101'],keyword:${keyword},pageSize:20,pageIndex:1},new AbortController().signal)
      expect(control.total).toBe(2)
    `
    else exercise+=`
      await until(()=>wrapper.text().includes(${a}) && wrapper.text().includes(${b}))
      expect(keyword()).toBe(${keyword})
      expect(wrapper.text()).not.toContain(${c})
    `
  }
  if (/\b(?:vi\.(?:mock\w*|spyOn|stub\w*)|mock\w*|msw|nock)\b|\.route\s*\(/i.test(helpers) ||
      !helpers.includes('=liveSession()')) throw new ServiceProblem(stale)
  return interaction+helpers+"\nit('Workstation live interaction',async()=>{"+exercise+
    "\n},30000)\n"+(input.feature==='focus'?'})\n':'')
}

export async function prepareJourney(api:string,ui:string,plan:JourneyService) {
  const read=async(root:string,entry:{file:string;digest:string})=>{
    const source=await readFile(join(root,entry.file),'utf8')
    if (sha256(source)!==entry.digest) throw new ServiceProblem(stale)
    return source
  }
  const source=journeyServer(await read(api,plan.api),plan.input)
  const interaction=page(await read(ui,plan.page),plan.input)
  await writeFile(join(api,plan.api.file),source,{mode:0o600})
  return interaction
}
