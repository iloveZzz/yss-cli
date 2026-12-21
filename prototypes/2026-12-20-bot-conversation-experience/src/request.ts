import { path } from './data'

export const wikiPath = 'wiki/scope.md'

// Only direct commands for a known fixture can enter the simulated write path.
// A verb in a question, quotation, constraint or history lookup is not permission.
const operation = /写入|新建|修改|同步|落盘|更新|保存到/
const direct =
  /^(?:请|帮我|麻烦|现在|直接|继续|先|仅|只|再|立即|重新|执行|确认|将|把|\s)*(?:写入|新建|修改|同步|落盘|更新|保存到|(?:模拟)?登录(?:业务)?规格|模拟登录的范围|wiki|docs\/spec\/mock-login\/)/i
const inquiry =
  /为什么|如何|怎么|是否|能否|可否|了吗|[?？]|吗[。!\s]*$|有没有|解释|请说明|说明一下|流程|步骤|查看|查阅|查一下|查询|检查一下|看看|只读|(?:写入|同步|修改)(?:状态|记录|历史|结果|情况|权限)|(?:已|曾经|上次)(?:写入|同步|修改)|(?:写入|同步)前先(?:确认|核对)|(?:只|仅|先)(?:核对|检查|确认|分析|讨论|了解)|^(?:核对|检查|确认一下|说明|分析|讨论|了解)/
const negative =
  /(?:勿|禁止|无需|暂缓|暂停|拒绝|取消|跳过|放弃|避免|别|不)[^。，,；;！？!?\n]*(?:写|改|同步|落盘|更新|执行|保存|新建)/

export function inspectRequest(text: string, delivery: string) {
  const command = text.normalize('NFKC').trim()
  const input = command + '\n' + delivery.normalize('NFKC')
  const wiki = /wiki/i.test(input)
  const spec = /登录(?:业务)?规格|mock-login/i.test(input)
  const files = input.match(/[\w./-]+\.[a-z]{2,6}\b/gi) || []
  const versions = input.match(/v\d+(?:\.\d+)*(?:[-+][\w.]+)?/gi) || []
  const declined = negative.test(input)
  const changeQuery = /^(?:这轮|上轮|上一轮|刚才|本轮)(?:改|修改|改动|变更)了哪些文件[?。]?$/.test(command)
  const ask = changeQuery || inquiry.test(input) || declined
  const preview = /预览|只看|仅展示/.test(input)
  const editing = operation.test(command)
  let problem = ''
  if (spec && wiki) problem = '包含两个目标，请分别发送登录规格和 Wiki 范围'
  else if (
    /推送|提交|部署|发布|发到|删除|重命名/.test(input.replace(/(?:不|勿|无需|不要|禁止)(?:提交|推送|部署|发布)/g, ''))
  )
    problem = '本演示只处理单个文件，请先移除额外操作'
  else if (versions.some((v) => v.toLowerCase() !== 'v0.2')) problem = '版本与当前草稿 v0.2 不一致，请核对原请求'
  else if (
    files.some((f) => ![path, wikiPath].includes(f)) ||
    !/登录(?:业务)?规格|mock-login|wiki/i.test(command) ||
    /覆盖全部|新建目录/.test(input)
  )
    problem = '请核对目标，演示仅支持模拟登录规格 v0.2 或 wiki/scope.md'
  else if (
    editing &&
    !ask &&
    !preview &&
    !command.split('\n').some((line) => operation.test(line) && direct.test(line))
  )
    problem = '未识别到明确的写入指令，请写清动作和目标'
  return { ask, changeQuery, declined, preview, editing, problem, wiki, file: wiki ? wikiPath : path }
}
