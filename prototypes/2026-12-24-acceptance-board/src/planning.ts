import { byId, lineage, type Task } from './model'

export function planForm(ids: string[], projects: string[], parent?: Task) {
  const pair = ids.length === 2 && ['AC-MUI-19', 'AC-MUI-33'].every((id) => ids.includes(id))
  return {
    ids: [...ids],
    editingRange: false,
    primary: '',
    projects: [...projects],
    title: parent
      ? '分项跟进 · ' + parent.title.slice(0, 80)
      : pair
        ? '核对取消后补建的跨端回执'
        : '跟进' + byId(ids[0]).title + (ids.length > 1 ? '等 ' + ids.length + ' 条' : ''),
    next:
      pair && !parent
        ? '在另一端重查旧 A9 与新计划，确认状态和数量分别正确。'
        : '逐条核对验收条件，记录实际结果、证据和待解决的问题。',
  }
}
export type PlanForm = ReturnType<typeof planForm>
export function origins(ids: string[]) {
  const choices = [...new Set(ids.flatMap((id) => byId(id).fr))]
  const common = choices.filter((f) => ids.every((id) => byId(id).fr.includes(f)))
  return common.length ? common : choices
}
export function parentKey(item: Task) {
  return item.parent ? 'p' + item.parent : 'root'
}
export function candidates(item: Task, tasks: Task[]) {
  const personal = tasks.filter((t) => !t.bot)
  const subtree = personal.filter(
    (t) => t.id === item.id || lineage(t, personal).some((a) => a.id === item.id),
  )
  const row = (t: Task) => '#' + t.id + ' ' + t.title
  return personal
    .map((t) => {
      const ancestors = lineage(t, personal)
      const reason =
        t.id === item.id
          ? '当前计划'
          : ancestors.some((a) => a.id === item.id)
            ? '下级不能成为上级'
            : t.primary !== item.primary
              ? '主需求不同'
              : subtree.some(
                    (x) =>
                      !(x.projects || ['pd-spec']).every((name) =>
                        (t.projects || ['pd-spec']).includes(name),
                      ),
                  )
                ? '工程范围不足'
                : subtree.some((x) => !x.ids.every((id) => t.ids.includes(id)))
                  ? '未覆盖全部验收'
                  : ''
      return {
        task: t,
        key: 'p' + t.id,
        reason,
        depth: ancestors.length,
        path: [t.primary, ...ancestors.map(row), row(t)].join(' › '),
      }
    })
    .sort(
      (a, b) =>
        Number(b.task.primary === item.primary) - Number(a.task.primary === item.primary) ||
        a.path.localeCompare(b.path, 'zh-CN', { numeric: true }),
    )
}
