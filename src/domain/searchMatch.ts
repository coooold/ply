type Range = [number, number]
type Match = {score: number, ranges: Range[]}

const wildcard = /[*?]/
const qualifier = /([/.#]|::)/
const word = /[\p{L}\p{N}]/u
const upper = /\p{Lu}/u
const lower = /\p{Ll}/u
const digit = /\p{N}/u
const slash = (text: string) => text.replaceAll('\\', '/')
const sameSeparator = (query: string, text: string) => query === text || (query !== '/' && text !== '/')

function boundary(previous: string, current: string, next: string) {
  return !previous || !word.test(previous) || (upper.test(current) && (lower.test(previous) || lower.test(next))) ||
    digit.test(previous) !== digit.test(current)
}

function merge(ranges: Range[]): Range[] {
  const merged: Range[] = []
  for (const [from, to] of ranges.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

function offsets(chars: string[]) {
  const positions = [0]
  for (const char of chars) positions.push(positions.at(-1)! + char.length)
  return positions
}

function literal(query: string, text: string): Match | undefined {
  const folded = text.toLowerCase()
  const needle = query.toLowerCase()
  const index = folded.indexOf(needle)
  if (index < 0) return

  const end = index + needle.length
  let range: Range = [index, end]
  if (text.length !== folded.length) {
    const chars = Array.from(text)
    const originalOffsets = offsets(chars)
    const foldedOffsets = offsets(chars.map(char => char.toLowerCase()))
    range = [originalOffsets[foldedOffsets.findIndex(to => to > index) - 1], originalOffsets[foldedOffsets.findIndex(to => to >= end)]]
  }
  const [from, to] = range
  const rank = to === text.length && from === 0 ? 1200 : from === 0 ? 1080 :
    boundary(text[from - 1] ?? '', text[from], text[from + 1] ?? '') ? 1000 : 940
  return {score: rank + Number(text.slice(from, to) === query) * 10 - Math.min(30, from), ranges: [range]}
}

function initials(query: string, text: string): Match | undefined {
  if (query.length > text.length || /\s/.test(query)) return
  const needles = Array.from(query.toLowerCase())
  if (needles.length < 2 || !needles.every(char => word.test(char))) return
  const foldedText = text.toLowerCase()
  let cursor = 0
  for (const needle of needles) {
    cursor = foldedText.indexOf(needle, cursor)
    if (cursor < 0) return
    cursor += needle.length
  }
  const chars = Array.from(text)
  const beginnings = chars.map((char, i) => boundary(chars[i - 1] ?? '', char, chars[i + 1] ?? ''))
  if (!beginnings.slice(1).some(Boolean)) return
  const folded = chars.map(char => char.toLowerCase())
  const positions = offsets(chars)

  // A skipped run can only land on a word start. Keep the best chained match at each position.
  type Chain = {score: number, index: number, previous?: Chain}
  let previous = folded.map((char, index): Chain | undefined =>
    char === needles[0] && beginnings[index] ? {score: 810 - Math.min(50, index), index} : undefined)
  for (const needle of needles.slice(1)) {
    let bestGap: Chain | undefined
    previous = folded.map((char, index) => {
      if (chars[index - 1] === '/') bestGap = undefined
      const gap = previous[index - 2]
      if (chars[index - 1] !== '/' && gap && (!bestGap || gap.score + gap.index > bestGap.score + bestGap.index)) bestGap = gap
      if (char !== needle) return
      const adjacent = previous[index - 1]
      const consecutiveScore = adjacent ? adjacent.score + 5 : -Infinity
      const gapScore = beginnings[index] && bestGap ? bestGap.score - (index - bestGap.index) : -Infinity
      const chain = consecutiveScore >= gapScore ? adjacent : bestGap
      if (chain) return {score: Math.max(consecutiveScore, gapScore), index, previous: chain}
    })
    if (!previous.some(Boolean)) return
  }

  let best: Chain | undefined
  for (const chain of previous) if (chain && (!best || chain.score > best.score)) best = chain
  if (!best) return
  const ranges: Range[] = []
  for (let chain: Chain | undefined = best; chain; chain = chain.previous) {
    ranges.push([positions[chain.index], positions[chain.index + 1]])
  }
  return {score: Math.min(900, best.score), ranges: merge(ranges)}
}

function glob(query: string, text: string): Match | undefined {
  const pattern = Array.from(query.toLowerCase())
  const chars = Array.from(text)
  const folded = chars.map(char => char.toLowerCase())
  const positions = offsets(chars)
  const ranges: Range[] = []
  let input = 0
  let token = 0
  let star = -1
  let starEnd = 0
  let beforeStar = 0

  // Retry from the last star when its suffix fails, keeping only fixed and single-character matches.
  while (input < chars.length) {
    if (pattern[token] === '*') {
      star = token++
      starEnd = input
      beforeStar = ranges.length
    } else if ((pattern[token] === '?' && chars[input] !== '/') || pattern[token] === folded[input]) {
      ranges.push([positions[input], positions[input + 1]])
      input++
      token++
    } else if (star >= 0) {
      input = ++starEnd
      token = star + 1
      ranges.length = beforeStar
    } else return
  }
  while (pattern[token] === '*') token++
  if (token === pattern.length) return {score: 860 + Math.min(50, ranges.length * 3), ranges: merge(ranges)}
}

function qualified(query: string, text: string): Match | undefined {
  const parts = query.split(qualifier)
  if (parts.length < 3 || parts.some(part => !part)) return
  const candidate = text.split(qualifier)
  if (candidate.length < parts.length) return
  const starts = [0]
  for (const part of candidate) starts.push(starts.at(-1)! + part.length)
  let best: Match | undefined
  for (let start = 0; start + parts.length <= candidate.length; start += 2) {
    if (!sameSeparator(parts[1], candidate[start + 1])) continue
    const ranges: Range[] = []
    let score = 1080
    for (let i = 0; i < parts.length; i++) {
      const offset = starts[start + i]
      if (i % 2) {
        if (!sameSeparator(parts[i], candidate[start + i])) break
        ranges.push([offset, starts[start + i + 1]])
      } else {
        const hit = literal(parts[i], candidate[start + i]) ?? initials(parts[i], candidate[start + i])
        if (!hit) break
        score = Math.min(score, hit.score)
        ranges.push(...hit.ranges.map(([a, b]): Range => [a + offset, b + offset]))
      }
      if (i === parts.length - 1 && (!best || score > best.score)) best = {score, ranges: merge(ranges)}
    }
  }
  return best
}

function matchTerm(query: string, text: string): Match | undefined {
  if (wildcard.test(query)) {
    const hit = glob(query, text)
    if (hit || !query.includes('/') || query.startsWith('/')) return hit
    for (let slashAt = text.indexOf('/'); slashAt >= 0; slashAt = text.indexOf('/', slashAt + 1)) {
      const offset = slashAt + 1
      const suffix = glob(query, text.slice(offset))
      if (suffix) return {...suffix, ranges: suffix.ranges.map(([from, to]) => [from + offset, to + offset])}
    }
    return
  }
  return literal(query, text) ?? (qualifier.test(query) ? qualified(query, text) : initials(query, text))
}

export function matchSearch(query: string, name: string, context = ''): Match | undefined {
  const pattern = slash(query.trim())
  if (!pattern) return {score: 0, ranges: []}
  const title = slash(name)
  const direct = matchTerm(pattern, title)
  if (direct) return direct

  const contexts = slash(context).split(/\s+·\s+/).filter(part => part && part !== title)
  const terms = pattern.split(/\s+/)
  if (terms.length > 1) {
    const hits: Match[] = []
    for (const term of terms) {
      const hit = matchTerm(term, title) ?? matchContext(term, contexts)
      if (!hit) break
      hits.push(hit)
    }
    if (hits.length === terms.length) {
      const score = hits.reduce((total, hit) => total + hit.score, 0) / hits.length - 40
      return {score, ranges: merge(hits.flatMap(hit => hit.ranges))}
    }
  }

  let best: Match | undefined
  const separators = pattern.match(/[/.#]|::/g) ?? []
  for (const part of contexts) {
    const contextual = matchTerm(pattern, part)
    if (contextual && (!best || contextual.score * 0.6 > best.score)) best = {score: contextual.score * 0.6, ranges: []}
    if (!separators.length) continue
    const lastSlash = part.lastIndexOf('/')
    if (part.slice(lastSlash + 1) === title) {
      if (contextual) best = preferQualified(best, contextual, lastSlash + 1)
      continue
    }
    const prefixes = new Set<string>()
    // Only a separator present between query components can join a qualifier to the name.
    for (const separator of new Set(separators)) {
      prefixes.add(part + separator)
      if (separator === '/') continue
      const stem = part.replace(/\.[\p{L}\p{N}]+$/u, '')
      if (stem !== part) prefixes.add(stem + separator)
    }
    for (const prefix of prefixes) {
      const hit = matchTerm(pattern, prefix + title)
      if (!hit) continue
      best = preferQualified(best, hit, prefix.length)
    }
  }
  return best
}

function matchContext(query: string, contexts: string[]): Match | undefined {
  for (const context of contexts) {
    const hit = matchTerm(query, context)
    if (hit) return {score: hit.score * 0.6, ranges: []}
  }
}

function preferQualified(best: Match | undefined, hit: Match, titleStart: number) {
  const ranges = hit.ranges.filter(([, to]) => to > titleStart)
    .map(([from, to]): Range => [Math.max(0, from - titleStart), to - titleStart])
  const score = hit.score * (ranges.length ? 0.9 : 0.6)
  return !best || score > best.score ? {score, ranges} : best
}

export function parseLocation(query: string): {query: string, line?: number, character?: number} {
  const text = query.trim()
  const match = /^(.+?)\s*:\s*(\d+)(?:\s*[:,]\s*(\d+))?$/.exec(text) ??
    /^(.+?)\s*\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\)$/.exec(text)
  if (!match) return {query: text}
  const target = match[1].trim()
  const line = Number(match[2])
  const column = match[3] === undefined ? undefined : Number(match[3])
  if (!target || !Number.isSafeInteger(line) || line < 1 ||
    (column !== undefined && (!Number.isSafeInteger(column) || column < 1))) return {query: text}
  return {query: target, line, ...(column === undefined ? {} : {character: column - 1})}
}
