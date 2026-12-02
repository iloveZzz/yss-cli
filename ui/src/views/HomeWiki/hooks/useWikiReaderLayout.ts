import { shallowRef } from 'vue'
import { readWikiReaderLayout, saveWikiReaderLayout, type WikiReaderLayout } from '@/services/workbench-wiki'

export const wikiPaneLimits = {
  directory: { min: 180, max: 420 },
  references: { min: 216, max: 460 },
}

const defaultLayout = { directory: 220, references: 260 }
const widths = shallowRef<WikiReaderLayout>()
const saveError = shallowRef(false)
let loading: Promise<void> | undefined
let saving = Promise.resolve()

export function useWikiReaderLayout() {
  loading ??= readWikiReaderLayout()
    .then((saved) => { widths.value = saved ?? defaultLayout })
    .catch(() => { widths.value = defaultLayout })

  function saveLayout(layout: number[]) {
    const [left, , right] = layout
    if (!Number.isFinite(left) || !Number.isFinite(right)) return
    const next = {
      directory: Math.round(left),
      references: Math.round(right),
    }
    if (next.directory < wikiPaneLimits.directory.min || next.directory > wikiPaneLimits.directory.max
      || next.references < wikiPaneLimits.references.min || next.references > wikiPaneLimits.references.max) return
    if (next.directory === widths.value?.directory && next.references === widths.value.references && !saveError.value) return
    widths.value = next
    saving = saving.then(async () => {
      try {
        await saveWikiReaderLayout(next)
        saveError.value = false
      } catch {
        saveError.value = true
      }
    })
  }

  return { widths, saveError, saveLayout }
}
