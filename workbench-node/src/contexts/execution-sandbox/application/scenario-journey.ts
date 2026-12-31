import { sha256 } from '../../../protocol.js'
import { safeText } from '../worktree/verification-sources.js'

type Feature='focus'|'unbound'|'retry'
type Base={file:string;digest:string}
export type PageHarness=Base&{side:'page';feature:Feature}
export type ApiHarness=Base&{side:'server';features:Feature[];module:string;className:string}
export type JourneyHarness=PageHarness|ApiHarness
type Input={feature:'retry'}|{feature:'focus'|'unbound';word:string;names:string[]}
export type JourneyService={kind:'journey';stamp:string;page:PageHarness;api:ApiHarness;input:Input}

// Reusable component drivers for families of interactions where a UI test
// supplies the mount, and another project supplies live fixtures. Detect
// capabilities, not repositories, Spec versions, test IDs or proof exports.
export function journeyHarness(file:string,text:string):JourneyHarness|undefined {
  if (file.endsWith('.java')) {
    const path=/^([a-zA-Z][\w-]*)\/src\/test\/java\/([a-zA-Z]\w*(?:\/\w+)*)\/(\w+Test)\.java$/.exec(file)
    if (!path || !text.includes('SCRM_TEST_PG_ENABLED') || !text.includes('RANDOM_PORT') ||
        !text.includes('JdbcTemplate jdbc') || !text.includes('@BeforeEach') || !text.includes('@DynamicPropertySource') ||
        !text.includes('local.server.port') || /@(?:Disabled|MockBean|MockitoBean)\b/.test(text)) return
    const features:Feature[]=[]
    if (text.includes('String bearer(long') && text.includes('List<String> allActions')) {
      if (text.includes('INSERT INTO t_crm_contact_focus_rel')) features.push('focus')
      if (text.includes('INSERT INTO t_wec_staff_friend_rel') && text.includes('INSERT INTO t_wec_contact_binding_rel'))
        features.push('unbound')
    }
    if (text.includes('publisher.publishReminder(') && text.includes(' t_msg_inbox_state ') &&
        text.includes('Idempotency-Key') && text.includes('createReminder(')) features.push('retry')
    if (features.length) return {file,digest:sha256(text),side:'server',features,module:path[1],
      className:path[2].replaceAll('/','.')+'.'+path[3]}
    return
  }
  if (!file.startsWith('tests/') || !text.includes('installApiSession') || !text.includes('vitest')) return
  const page=(feature:Feature):PageHarness=>({side:'page',file,digest:sha256(text),feature})
  if (text.includes('useNotificationCenter(') && text.includes('await center.retryRead()') &&
      text.includes('writableUnread.value') && text.includes('function setup()')) return page('retry')
  if (text.includes('WorkbenchPreviewSheet') && text.includes('function launch(') &&
      text.includes('function openFull()') && text.includes('dashboard.drilldown(')) {
    if (text.includes('WorkbenchFriendPreviewSpec') && text.includes('unboundOnly: true') &&
        text.includes('friends.findFriends')) return page('unbound')
    if (text.includes('WorkbenchContactPreviewSpec') && text.includes('useRemoteContacts(') &&
        text.includes('loadRemoteContactPage')) return page('focus')
  }
}

// Only unambiguous literal examples can become input parameters. Negative
// controls are independent synthetic data in the disposable database.
export function inferJourney({instruction,expected,context}:{instruction:string;expected:string;context:string[][]}):Input|undefined {
  const domain=context.flat().join(' ')
  if (domain.includes('通知') && /提醒通知/.test(instruction) && /(?:回信|响应).*?(?:中断|丢失)/.test(instruction) &&
      instruction.includes('重试') && /已读/.test(expected) && /一次/.test(expected) && /仍未读/.test(expected) &&
      /提醒.{0,5}未完成/.test(expected) && /恢复/.test(expected)) return {feature:'retry'}
  if (!instruction.includes('预览') || !instruction.includes('完整列表')) return
  const words=[...instruction.matchAll(/[「“]([\p{L}]{1,8})[」”]/gu)]
  if (words.length!==1 || !safeText(words[0][1])) return
  const word=words[0][1]
  if (domain.includes('好友') && instruction.includes('昵称') && /他人/.test(instruction) && /删除/.test(instruction) &&
      /本人/.test(expected) && /未关联/.test(expected) && /有效/.test(expected) && /数量一致/.test(expected)) {
    const other=word.includes('外')?'旁':'外'
    return {feature:'unbound',word,names:[word+'甲',word+'乙',other+'对照']}
  }
  const people=/负责([\p{L}]{2,8})、([\p{L}]{2,8})和([\p{L}]{2,8})，仅关注前两人/u.exec(instruction)
  if (people && domain.includes('联系人') && expected.includes('重点关注') && expected.includes(word) &&
      expected.includes(people[1]) && people[1].includes(word) && !people[2].includes(word) && people[3].includes(word) &&
      new Set(people.slice(1)).size===3 && people.slice(1).every(safeText))
    return {feature:'focus',word,names:people.slice(1)}
}
