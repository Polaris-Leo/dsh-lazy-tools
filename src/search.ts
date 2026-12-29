/**
 * Shared keyword ranking for tool and skill discovery.
 *
 * An exact name takes precedence. English matches words, while Chinese can
 * match a whole phrase or all of its multi-character words.
 * @module @nakiripolaris/dsh-lazy-tools/search
 */

type SearchEntry = {
  readonly name: string
  readonly description: string
  /** Optional tool-only hints. Skill ranking does not depend on routes. */
  readonly route?: string
  readonly summary?: string
}

const chineseWords = new Intl.Segmenter('zh', { granularity: 'word' })

interface Phrase {
  readonly text: string
  readonly words: readonly string[]
}

function rankEntry(entry: SearchEntry, words: ReadonlySet<string>, phrases: readonly Phrase[]): number {
  const name = entry.name.toLowerCase()
  const description = entry.description.toLowerCase()
  const lead = entry.summary?.toLowerCase()
  // A Chinese capability title can span several segmented words. Reward
  // the whole title when it occurs verbatim inside a longer instruction.
  const title = phrases.length && lead?.match(/^\p{Script=Han}{3,}/u)?.[0]
  let score = title && phrases.some(phrase => phrase.text.includes(title)) ? 16 : 0
  // Phrase-only queries never consult the English token sets.
  if (words.size) {
    const nameWords = new Set(name.match(/[a-z0-9]+/g))
    const descriptionWords = new Set(description.match(/[a-z0-9]+/g))
    const topic = new Set(entry.route?.split(' '))
    const leadWords = new Set(lead?.match(/[a-z0-9]+/g))
    const action = name.split('_').at(-1)
    for (const word of words) {
      // A verb in a longer request can name a generic tool ("read") as
      // well as an action on a specific resource. Exact queries win below.
      if (name === word) score += lead && words.size > 1 ? 26 : 100
      else if (nameWords.has(word)) score += 10
      if (descriptionWords.has(word)) score += 3
      if (leadWords.has(word)) score += 2
      if (lead && name !== word && action === word) score += 4
      if (topic.has(word)) score += 2
      // A list operation may be named "status" or "inspect". Distinguish
      // those definitions from mutations that only mention lists in passing.
      if (word === 'list' && lead?.startsWith('list ')) score += 8
    }
  }
  for (const phrase of phrases) {
    // Short Chinese capabilities often appear inside longer instructions.
    // Match informative segments near the start of the definition even
    // when the rest of the sentence contains unrelated request details.
    if (lead) {
      for (const word of phrase.words) {
        if (lead.includes(word)) score += Math.min(8, word.length * 2)
      }
    }
    if (name.includes(phrase.text)) score += 20
    else if (description.includes(phrase.text)) score += 8
    // Multi-character words can appear in a different order. Requiring all of
    // them avoids matching a long query on one common word such as 文件.
    else if (phrase.words.length > 1
      && phrase.words.every(word => name.includes(word) || description.includes(word))) score += 3
  }
  return score
}

/**
 * Return matching entry names, ranked and capped at `limit`.
 * @param query - keyword query (Chinese and English both work).
 * @param schemas - the searchable catalog.
 * @param limit - maximum number of matches to return.
 * @param uniqueBest - for automatic hints only, suppress tied top scores.
 * @returns matched tool names ordered by descending score.
 */
export function searchSchemas(query: string, schemas: readonly SearchEntry[], limit: number, uniqueBest = false): string[] {
  if (!Number.isSafeInteger(limit) || limit < 1) return []
  const exactName = query.trim().toLowerCase()
  const words = new Set(exactName.match(/[a-z0-9]+/g))
  const phrases = [...new Set(exactName.match(/\p{Script=Han}+/gu))].map(text => ({
    text,
    words: [...new Set([...chineseWords.segment(text)]
      .filter(({ segment, isWordLike }) => isWordLike && [...segment].length >= 2)
      .map(({ segment }) => segment))],
  }))
  const ranked = schemas
    .map((entry) => ({ name: entry.name, exact: entry.name.toLowerCase() === exactName, score: rankEntry(entry, words, phrases) }))
    .filter((result) => result.exact || result.score > 0)
    .sort((left, right) => Number(right.exact) - Number(left.exact) || right.score - left.score)
  if (uniqueBest && ranked.length > 1 && !ranked[0].exact && ranked[0].score === ranked[1].score) return []
  return ranked.slice(0, limit).map((result) => result.name)
}
