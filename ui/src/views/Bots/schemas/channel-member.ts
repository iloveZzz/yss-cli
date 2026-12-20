import { assistantLabel, type Assistant } from '@/services/workbench-bots'

export function nameOf(id: string, assistants: Assistant[]) {
  const info = assistants.find(row => row.id === id)
  if (!info) return id
  const duplicate = assistants.some(other => other.id !== id && other.settings.name === info.settings.name)
  return duplicate ? assistantLabel(info, assistants) : info.settings.name
}
