// Held by the open draft only. Identity tokens are for comparison and must never be rendered.
export interface RouteMember {
  id: string
  name: string
  service: string
  project: string
  scope: string
}
export interface ChannelRoutePreview {
  awaitingRoster?: number
  policy: string
  destination: string
  access: string
  project: string
  projectKey: string
  permission?: string
  source: string
  members: RouteMember[]
  coordination: string
}

export function routeDifferences(before?: ChannelRoutePreview, after?: ChannelRoutePreview) {
  if (!before || !after) return []
  const changes: string[] = []
  const diff = (label: string, left: string, right: string) => {
    if (left !== right) changes.push(label + ' · ' + left + ' → ' + right)
  }
  diff('分配方式', before.policy, after.policy)
  diff('去向', before.destination, after.destination)
  diff('权限', before.access, after.access)
  if (before.access === after.access && before.permission !== after.permission) changes.push('话题权限已变化')
  if (before.project !== after.project) diff('工程', before.project, after.project)
  else if (before.projectKey !== after.projectKey) changes.push('工程或工作区绑定已变化')
  if (before.source !== after.source) {
    changes.push(!after.source ? '不再接续上一条答复' : before.source ? '追问所指的答复已变化' : '将接续上一条答复')
  }
  if (before.coordination !== after.coordination && before.coordination && after.coordination)
    changes.push('事项主持、协作名单或成员授权已变化')
  const previous = new Map(before.members.map(member => [member.id, member]))
  for (const member of after.members) {
    const prior = previous.get(member.id)
    if (!prior) {
      if (before.destination === after.destination) changes.push(member.name + ' · 接手人身份已更换')
      continue
    }
    diff(member.name + '的服务', prior.service, member.service)
    if (before.project === after.project) diff(member.name + '的工程', prior.project, member.project)
    if (prior.scope !== member.scope && prior.service === member.service && prior.project === member.project &&
        before.projectKey === after.projectKey && before.access === after.access)
      changes.push(member.name + ' · 服务账号、接收范围或成员配置已变化')
  }
  return changes
}
