import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { env } from '@huggingface/transformers'
import { LocalEmbedder } from './services/vector/LocalEmbedder.js'
import { ChromaSearchStrategy } from './services/worker/search/strategies/ChromaSearchStrategy.js'

// Single project, private IPC only. No HTTP listener, personal settings, history or disk index.
env.allowRemoteModels = false
env.allowLocalModels = true
env.useFSCache = false
env.useBrowserCache = false
env.localModelPath = import.meta.dirname + '/'
const assets = JSON.parse(readFileSync(join(import.meta.dirname, 'assets.json')))
for (const [file, sha] of Object.entries(assets.files)) {
  const bytes = readFileSync(join(import.meta.dirname, assets.model, file))
  if (createHash('sha256').update(bytes).digest('hex') !== sha) throw Error('Damaged local model')
}
// A single immutable encoding profile per process. Switching profiles requires a rebuild.
const legacy = process.argv.includes('--legacy-cls')
const encoder = new LocalEmbedder({
  repo: assets.model, dims: 384, dtype: 'q8', pooling: legacy ? 'cls' : 'mean', maxTokens: 512,
  queryPrefix: 'query: ', passagePrefix: 'passage: ',
}, 2)

async function search({query, keys}) {
  const allowed = keys.map(key => {
    const row = records.get(key)
    if (!row || !vectors.has(row.id)) throw Error('Outdated index')
    return row
  })
  const rows = new Map(allowed.map(row => [row.id,row]))
  // Supply the strategy's vector and observation ports from the very same ACL snapshot.
  // Never rank foreign rows, even if the caller asks for more candidates.
  const [q] = await encoder.embed([query], 'query')
  const ranked = allowed.map(({id}) => {
    const v = vectors.get(id)
    let dot = 0
    for (let i = 0; i < v.length; ++i) dot += v[i] * q[i]
    return {id, distance: 1 - dot}
  }).sort((a,b) => a.distance - b.distance)
  const strategy = new ChromaSearchStrategy({
    async queryChroma(_, limit, _filter, progress) {
      const batch = ranked.slice(0,limit)
      progress.exhausted = batch.length === ranked.length
      return {
        ids: batch.map(r => r.id), distances: batch.map(r => r.distance),
        metadatas: batch.map(() => ({doc_type:'observation'})),
      }
    },
  }, {
    getObservationsByIds: ids => ids.map(id => rows.get(id)),
  }, 0, legacy ? 0.067 : 0.145)
  const result = await strategy.search({
    query, searchType:'observations', orderBy:'relevance', limit:Math.max(1, allowed.length),
  })
  const semantic = new Set(result.results.observations.map(row => row.key))
  const terms = query.normalize('NFKC').toLowerCase().split(/[\s,、;]+/u).filter(Boolean)
  // Keep ranking inside the authorised set. Only YSS can judge whether a
  // neighbour answers the question, using the current original and its scope.
  const matches = []
  for (const [index, {id,distance}] of ranked.entries()) {
    const {key,lookup} = rows.get(id)
    const exact = terms.every(term => lookup.includes(term))
    if (!exact && !semantic.has(key)) continue
    const source = exact ? (semantic.has(key) ? 'both' : 'exact') : 'semantic'
    matches.push([key, {source, distance, rank:index + 1}])
  }
  return matches
}

let stopping = false
const records = new Map()
const vectors = new Map()
let sequence = 0
let generation = 0
async function handle(request) {
  if (request.op === 'prepare' || request.op === 'patch') {
    if (request.op === 'prepare' && generation) throw Error('Already initialized')
    if (request.generation !== generation + 1) throw Error('Stale update')
    for (const key of request.remove ?? []) {
      const old = records.get(key)
      if (!old || !vectors.has(old.id)) throw Error('Unverified removal')
      vectors.get(old.id).fill(0)
      vectors.delete(old.id)
      records.delete(key)
    }
    const rows = request.rows
    if (!rows.length && !generation) await encoder.embed(['检索'])
    // Single-row inference keeps dynamic quantization independent of other assistants' text.
    for (const {key,text,aliases=[]} of rows) {
      if (records.has(key)) throw Error('Repeated version')
      const id = ++sequence
      if (stopping) throw Error('Interrupted')
      const [value] = await encoder.embed([text])
      if (stopping) throw Error('Interrupted')
      const lookup = [text,...aliases].join(' ').normalize('NFKC').toLowerCase()
      records.set(key, {id, key, lookup, created_at_epoch:Date.now()})
      vectors.set(id, value)
    }
    generation++
    const vectorKeys = [...records.values()].filter(row=>vectors.has(row.id)).map(row=>row.key)
    return {generation, keys:[...records.keys()], vectorKeys, vectors:vectors.size, rss:process.memoryUsage.rss()}
  }
  if (request.op === 'query' && request.generation === generation) return search(request)
  if (request.op === 'clear') {
    records.clear()
    for (const vector of vectors.values()) vector.fill(0)
    vectors.clear()
    return [records.size,vectors.size]
  }
  throw Error('Unsupported operation')
}
if (process.argv.includes('--verify')) {
  await handle({op:'prepare', generation:1, rows:[{key:'check', text:'本地检索'}]})
  const result = await handle({op:'query', generation:1, query:'本地检索', keys:['check']})
  if (result[0]?.[0] !== 'check' || result[0]?.[1]?.source !== 'both' || result[0][1].rank !== 1 || !Number.isFinite(result[0][1].distance)) throw Error('Local retrieval self check failed')
  console.log('Claude-Mem',assets.version,encoder.modelId)
  await encoder.extractor.model.dispose()
}
let chain = Promise.resolve()
process.on('disconnect', async () => {
  stopping = true
  await chain
  await encoder.extractor?.model.dispose()
})
process.on('message', request => {
  if (request.op === 'clear') stopping = true
  chain = chain.then(async () => {
    if (!process.connected) return
    try {
      if (stopping && request.op !== 'clear') throw Error('Interrupted')
      const result = await handle(request)
      if (process.connected) process.send({id:request.id, result})
    } catch { if (process.connected) process.send({id:request.id, error:true}) }
  })
})
