import { permitted, type BoardContext } from './board-context.js'
import { isAdoptionProduct, type BoardState, type Work } from '../../../protocol/acceptance-board.js'

export function linkReferencedProducts(ctx: BoardContext, state: BoardState, t: Work) {
  if (!t.scope || !ctx.shared) return
  for (const product of t.proofs) {
    const job = product.job
    if (
      !job ||
      !isAdoptionProduct(product) ||
      !t.attempts.some((a) => a.job === job && a.status === 'completed') ||
      !ctx.verify(product, t)
    )
      continue
    const references = ctx.reader(t.scope.spec)?.evidence.find((f) => f.id === product.id)?.related ?? []
    for (const finding of references) {
      if (t.links.some((l) => l.finding === finding && l.job === job && l.product === product.id)) continue
      const source = state.tasks.find(
        (w) =>
          w.scope?.spec === t.scope?.spec &&
          w.scope?.version === product.version &&
          permitted(ctx, w, 'view') &&
          w.proofs.some((p) => p.id === finding && p.job !== job && ctx.verify(p, w)),
      )
      if (source) t.links.push({ finding, job, product: product.id, active: true, changes: [] })
    }
  }
}
