type ReadingLocation = { page: string; section?: string }
type ReadingPosition = ReadingLocation & { top: number }

export function createReadingPositions() {
  const session = performance.timeOrigin.toString(36) + '-'
  let sequence = 0
  const positions = new Map<string, ReadingPosition>()

  function registerVisit() {
    const existing = window.history.state?.wikiReadingVisit
    if (typeof existing === 'string' && existing.startsWith(session)) return existing
    const visit = session + ++sequence
    window.history.replaceState({ ...window.history.state, wikiReadingVisit: visit }, '')
    return visit
  }

  function remember(visit: string, location: ReadingLocation, top: number) {
    positions.set(visit, { page: location.page, section: location.section, top })
  }

  function restore(location: ReadingLocation, ...visits: (string | undefined)[]) {
    for (const visit of visits) {
      if (!visit) continue
      const position = positions.get(visit)
      if (position?.page === location.page && position.section === location.section) return position.top
    }
  }

  return { registerVisit, remember, restore, clear: () => positions.clear() }
}
