export function inferModelSupportsVision(model: { provider: string, id: string } | null): boolean {
  if (!model) return true
  const id = model.id.toLowerCase()
  // Known text-only reasoning/chat models
  if (
    id.includes('deepseek-reasoner') ||
    id.includes('deepseek-chat') ||
    id.includes('deepseek-r1') ||
    id === 'o1-mini' ||
    id === 'o3-mini' ||
    id.includes('text-only')
  ) {
    return false
  }
  return true
}
