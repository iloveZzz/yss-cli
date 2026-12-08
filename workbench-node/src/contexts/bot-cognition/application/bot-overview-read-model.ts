export interface BotOverviewReadPort<TSnapshot = unknown, TTeamContext = unknown> {
  snapshot(entry: 'workbench' | 'dsh', teamContext?: TTeamContext): TSnapshot
}

/**
 * CQRS-lite event-invalidated read-model projection for BotOverview (FR-04.3 / AC-04).
 * Decouples callers and HTTP routes from the 13 write services behind `BotOverviewService`,
 * caching read snapshots per entry and invalidating automatically on DomainEventBus mutations.
 */
export class BotOverviewReadModel<TSnapshot = unknown, TTeamContext = unknown> {
  private generation = 0
  private lastInvalidatedAt: string | null = null
  private readonly cache = new Map<string, { readonly generation: number, readonly value: TSnapshot }>()

  constructor(private readonly readPort: BotOverviewReadPort<TSnapshot, TTeamContext>) {}

  invalidate(): void {
    this.generation += 1
    this.lastInvalidatedAt = new Date().toISOString()
    this.cache.clear()
  }

  stats(): { readonly generation: number, readonly lastInvalidatedAt: string | null, readonly cacheSize: number } {
    return {
      generation: this.generation,
      lastInvalidatedAt: this.lastInvalidatedAt,
      cacheSize: this.cache.size,
    }
  }

  snapshot(entry: 'workbench' | 'dsh', teamContext?: TTeamContext): TSnapshot {
    // Only cache when no live ephemeral teamContext override is supplied; otherwise build fresh
    if (teamContext !== undefined) {
      return this.readPort.snapshot(entry, teamContext)
    }
    const existing = this.cache.get(entry)
    if (existing && existing.generation === this.generation) {
      return existing.value
    }
    const value = this.readPort.snapshot(entry)
    this.cache.set(entry, { generation: this.generation, value })
    return value
  }
}
