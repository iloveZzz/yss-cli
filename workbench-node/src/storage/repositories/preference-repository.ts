import type { z } from 'zod'
import type { WorkbenchStore } from '../../store.js'
import { wikiReaderLayout } from '../../contexts/spec-governance/index.js'

export type WikiReaderLayout = z.infer<typeof wikiReaderLayout>

const UI_PREFERENCE_KIND = 'uiPreference'
const WIKI_READER_LAYOUT_ID = 'wikiReaderLayout'

/**
 * Typed persistence boundary for user UI preferences stored in the workbench database.
 */
export class PreferenceRepository {
  constructor(private readonly store: WorkbenchStore) {}

  getWikiReaderLayout(): WikiReaderLayout | null {
    const saved = wikiReaderLayout.safeParse(
      this.store.extensionById(UI_PREFERENCE_KIND, WIKI_READER_LAYOUT_ID),
    )
    return saved.success ? saved.data : null
  }

  saveWikiReaderLayout(input: unknown): { layout: WikiReaderLayout, changed: boolean } {
    const layout = wikiReaderLayout.parse(input)
    const saved = this.store.extensionById(UI_PREFERENCE_KIND, WIKI_READER_LAYOUT_ID)
    if (saved?.directory === layout.directory && saved?.references === layout.references) {
      return { layout, changed: false }
    }
    this.store.saveExtension(UI_PREFERENCE_KIND, WIKI_READER_LAYOUT_ID, layout)
    return { layout, changed: true }
  }
}
