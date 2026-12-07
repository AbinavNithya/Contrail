import { termsOf } from "./words.ts"

/** A passage of one source in the context group. */
export type Passage = { id: number; sourceId: number; title: string; text: string }
export type Hit = { passage: Passage; score: number }
/** Query terms with their weights. */
export type Query = Map<string, number>

export type Focus = {
  /** Passages to show the model, best first, a few per source at most. */
  hits: Hit[]
  /** How strongly the query pulls on each source, 0 to 1. */
  relevance: Map<number, number>
  /** The query terms that matched most, which the editor underlines in the draft. */
  terms: Set<string>
}

const K1 = 1.2
const B = 0.75
/** A best score below this reads as a weak match: the meters stay low instead of stretching to full. */
const CONFIDENT_SCORE = 6

/** Weighted text in, weighted terms out. */
export function queryOf(parts: [text: string, weight: number][]): Query {
  const query: Query = new Map()
  for (const [text, weight] of parts) for (const term of termsOf(text)) query.set(term, (query.get(term) ?? 0) + weight)
  return query
}

/** Okapi BM25 over the passages: fast, needs no model, and works the same on a page or a whole book. */
export function createIndex(passages: Passage[]) {
  const postings = new Map<string, { id: number; tf: number }[]>()
  const lengths = passages.map((passage) => {
    const terms = termsOf(passage.text)
    const counts = new Map<string, number>()
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1)
    for (const [term, tf] of counts) {
      const list = postings.get(term)
      if (list) list.push({ id: passage.id, tf })
      else postings.set(term, [{ id: passage.id, tf }])
    }
    return terms.length
  })
  const average = lengths.reduce((sum, length) => sum + length, 0) / (lengths.length || 1) || 1

  function score(query: Query) {
    const scores = new Float64Array(passages.length)
    const byTerm = new Map<string, Float64Array>()
    for (const [term, weight] of query) {
      const list = postings.get(term)
      if (!list) continue
      const idf = Math.log(1 + (passages.length - list.length + 0.5) / (list.length + 0.5))
      const contributions = new Float64Array(passages.length)
      for (const { id, tf } of list) {
        const value = weight * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * lengths[id]) / average)))
        scores[id] += value
        contributions[id] = value
      }
      byTerm.set(term, contributions)
    }
    return { scores, byTerm }
  }

  return {
    size: passages.length,
    passages,
    /**
     * The passages to quote for `query`: best first, at most `perSource` from one source, until `budget` characters.
     * `always` passages (pinned ones) are left out here, as the prompt carries them anyway.
     */
    focus(query: Query, options: { budget: number; perSource: number; limit: number; exclude?: Set<string> }): Focus {
      const { scores, byTerm } = score(query)
      const ranked = passages
        .map((passage) => ({ passage, score: scores[passage.id] }))
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score)

      const best = ranked[0]?.score ?? 0
      const scale = Math.max(best, CONFIDENT_SCORE)
      const relevance = new Map<number, number>()
      for (const hit of ranked) if (!relevance.has(hit.passage.sourceId)) relevance.set(hit.passage.sourceId, hit.score / scale)

      const hits: Hit[] = []
      const perSource = new Map<number, number>()
      let used = 0
      for (const hit of ranked) {
        if (hits.length >= options.limit) break
        if (hit.score < best * 0.25) break
        if (options.exclude?.has(hit.passage.text)) continue
        const count = perSource.get(hit.passage.sourceId) ?? 0
        if (count >= options.perSource) continue
        if (used + hit.passage.text.length > options.budget && hits.length > 0) continue
        hits.push({ passage: hit.passage, score: hit.score / scale })
        perSource.set(hit.passage.sourceId, count + 1)
        used += hit.passage.text.length
      }

      const totals = [...byTerm].map(([term, contributions]) => [term, hits.reduce((sum, hit) => sum + contributions[hit.passage.id], 0)] as const)
      const terms = new Set(
        totals
          .filter(([, total]) => total > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([term]) => term),
      )
      return { hits, relevance, terms }
    },
  }
}

export type Index = ReturnType<typeof createIndex>
