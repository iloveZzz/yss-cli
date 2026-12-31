const evidence: Record<string, string> = {
  verified: '已验证配方',
  candidate: '候选配方',
  blocked: '验证受阻',
}
export function recipeEvidence(status: string) {
  return evidence[status] ?? '验证情况未知'
}

export function maintenanceChanges(changes: { path: string; action: string }[]) {
  const skills = new Map<string, Set<string>>()
  const files: string[] = []
  for (const { path } of changes) {
    const match = /^\.(?:agents|claude|codex|cursor|pi|workbuddy)\/skills\/([^/]+)\/(.+)$/.exec(path)
    if (!match) {
      if (path !== '.yss/project.json') files.push(path)
      continue
    }
    const [, name, value] = match
    const materials = skills.get(name) ?? new Set<string>()
    materials.add(value === 'SKILL.md' ? '正文' : value.startsWith('scripts/') ? '脚本'
      : value.startsWith('references/') ? '参考资料' : '配套文件')
    skills.set(name, materials)
  }
  return {
    skills: [...skills].map(([name, materials]) => ({ name, materials: [...materials].join('、') })),
    files,
  }
}
