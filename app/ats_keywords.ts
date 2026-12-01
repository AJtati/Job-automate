export interface AtsKeyword {
  term: string;
  aliases: string[];
  category: "technical" | "behavioral";
  importance: "required" | "preferred";
}

// Collapse spelling, punctuation and case differences without treating C, C#
// and C++ as the same skill or dropping letters from non-English terms.
export function atsKeywordKey(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}+#]+/gu, " ").trim();
}

function containsKey(haystack: string, key: string): boolean {
  return Boolean(key && ` ${haystack} `.includes(` ${key} `));
}

export function atsKeywordMatches(text: string, keyword: Pick<AtsKeyword, "term" | "aliases">): boolean {
  const haystack = atsKeywordKey(text);
  return [keyword.term, ...keyword.aliases].some(term => containsKey(haystack, atsKeywordKey(term)));
}

export function indexAtsKeywords(keywords: AtsKeyword[] = []): Map<string, AtsKeyword> {
  return new Map(keywords.flatMap(keyword =>
    [keyword.term, ...keyword.aliases].map(term => [atsKeywordKey(term), keyword] as const)));
}

/** Validate model suggestions against the posting and supplied candidate text. */
export function parseAtsKeywords(raw: unknown, postingText: string, suppliedTerms: string[], candidateText: string): AtsKeyword[] {
  if (!Array.isArray(raw)) return [];
  const posting = atsKeywordKey(postingText);
  const supplied = new Set(suppliedTerms.map(atsKeywordKey));
  const candidate = atsKeywordKey(candidateText);
  const inPosting = (key: string) => supplied.has(key) || containsKey(posting, key);
  const byTerm = new Map<string, AtsKeyword>();

  for (const entry of raw.slice(0, 36)) {
    if (typeof entry?.term !== "string" || entry.term.length > 100) continue;
    const term = entry.term.trim();
    const key = atsKeywordKey(term);
    if (!inPosting(key) || !key || !["technical", "behavioral"].includes(entry.category) ||
      !["required", "preferred"].includes(entry.importance)) continue;
    let keyword = byTerm.get(key);
    if (!keyword) {
      keyword = { term, aliases: [], category: entry.category, importance: entry.importance };
      byTerm.set(key, keyword);
    }
    if (entry.importance === "required") keyword.importance = "required";
    const known = new Set([key, ...keyword.aliases.map(atsKeywordKey)]);
    for (const alias of Array.isArray(entry.aliases) ? entry.aliases.slice(0, 8) : []) {
      if (typeof alias !== "string" || alias.length > 100) continue;
      const aliasKey = atsKeywordKey(alias);
      if (!aliasKey || known.has(aliasKey) || (!inPosting(aliasKey) && !containsKey(candidate, aliasKey))) continue;
      keyword.aliases.push(alias.trim());
      known.add(aliasKey);
    }
  }

  // The model may include an alias as a second row. Remove that row only when
  // there is a single group that accounts for all of its names.
  const groups = [...byTerm.values()].sort((a, b) => b.aliases.length - a.aliases.length || b.term.length - a.term.length);
  const kept: AtsKeyword[] = [];
  for (const group of groups) {
    const names = [group.term, ...group.aliases].map(atsKeywordKey);
    const parents = kept.filter(other => other.category === group.category &&
      names.every(name => [other.term, ...other.aliases].some(term => atsKeywordKey(term) === name)));
    const parent = parents.length === 1 ? parents[0] : undefined;
    if (parent) {
      if (group.importance === "required") parent.importance = "required";
      continue;
    }
    kept.push(group);
  }

  // Ambiguous aliases shared by distinct requirements must not satisfy both.
  const primaryKeys = new Set(kept.map(group => atsKeywordKey(group.term)));
  const aliasCounts = new Map<string, number>();
  for (const group of kept) for (const alias of group.aliases) {
    const key = atsKeywordKey(alias);
    aliasCounts.set(key, (aliasCounts.get(key) || 0) + 1);
  }
  const keptSet = new Set(kept);
  return [...byTerm.values()].filter(group => keptSet.has(group)).map(group => ({
    ...group,
    aliases: group.aliases.filter(alias => {
      const key = atsKeywordKey(alias);
      return !primaryKeys.has(key) && aliasCounts.get(key) === 1;
    }),
  }));
}
