import { terms } from "@/lib/ingest/cluster";
import type { Article } from "@/lib/types";
import { splitPassages } from "./passages";
import type { AskRequest, Evidence } from "./types";

const filler = new Set(
  "ask pulse tell please happening happen happened know explain summarize headline story coverage compare much many detail else mean give".split(" "),
);

function stem(word: string) {
  // Only for local matching. Postgres applies its own English stemmer.
  return word.length > 4 ? word.replace(/ed?$/, "") : word;
}

export function keywords(text: string): string[] {
  return [...new Set(terms(text).filter((word) => !filler.has(word)))];
}

export function matchesQuery(words: string[], text: string) {
  const tokens = new Set(terms(text).map(stem));
  return words.some((word) => tokens.has(stem(word)));
}

/** BM25 over the candidate set. Score short passages independently so a detail
 * buried in a long story can outweigh a passing mention in a headline. */
export function bm25(query: string[], documents: string[]): number[] {
  const words = [...new Set(query.map(stem))];
  const texts = documents.map((text) => terms(text).map(stem));
  const average = texts.reduce((sum, words) => sum + words.length, 0) / texts.length || 1;
  const frequencies = texts.map((words) => {
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return counts;
  });
  const weights = words.map((word) => {
    const count = frequencies.filter((doc) => doc.has(word)).length;
    return Math.log(1 + (documents.length - count + 0.5) / (count + 0.5));
  });
  return frequencies.map((doc, index) => {
    const lengthPenalty = 1.2 * (0.25 + 0.75 * texts[index].length / average);
    return words.reduce((score, word, i) => {
      const frequency = doc.get(word) ?? 0;
      return score + weights[i] * (frequency * 2.2) / (frequency + lengthPenalty);
    }, 0);
  });
}

function rankPassages(story: Article, query: string[]) {
  const passages = splitPassages(story.body);
  const scores = bm25(query, passages);
  return passages.map((text, i) => ({ text, score: scores[i], i }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .sort((a, b) => a.i - b.i)
    .map(({ text }) => text);
}

/** Optional local cross-encoder. A partial, invalid or timed-out ranking leaves
 * the complete BM25 order intact. No client-supplied endpoints or model names. */
async function crossEncoder(question: string, documents: string[]) {
  const url = process.env.ASK_RERANK_URL;
  const model = process.env.ASK_RERANK_MODEL;
  if (!url || !model || documents.length < 2) return null;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
      body: JSON.stringify({ model, query: question, documents }),
    });
    if (!response.ok) return null;
    const { results } = await response.json();
    if (!Array.isArray(results) || results.length !== documents.length) return null;
    const scores = new Map<number, number>();
    for (const { index, relevance_score: score } of results) {
      if (!Number.isInteger(index) || index < 0 || index >= documents.length || !Number.isFinite(score)) return null;
      scores.set(index, score);
    }
    return scores.size === documents.length ? scores : null;
  } catch {
    return null;
  }
}

export async function rerank(
  request: AskRequest, stories: Article[], contextualQuery: string, previous: string[],
): Promise<Evidence[]> {
  const focus = keywords(request.question);
  const query = focus.length ? focus : keywords(contextualQuery);
  const candidates = stories.map((story) => {
    const evidence = {
      title: story.title.slice(0, 220),
      summary: story.summary.slice(0, 400),
      publisher: story.source.name.slice(0, 80),
      publishedAt: story.publishedAt,
      slug: story.slug,
      passages: rankPassages(story, query),
    };
    const document = [evidence.title, evidence.summary, ...evidence.passages].join("\n");
    return { evidence, document, publisher: story.source.id };
  });
  const scores = bm25(query, candidates.map((item) => item.document));
  const ranked = candidates.map((item, index) => ({
    ...item, score: scores[index] + (previous.includes(item.evidence.slug) ? 1 : 0),
  })).sort((a, b) => b.score - a.score);

  // The selected story always retains source 1, even if a different report
  // answers the follow-up more directly. Preserve chronology for headline lists.
  const selected = ranked.find((item) => item.evidence.slug === request.articleSlug);
  const pool = ranked.filter((item) => item !== selected).slice(0, 24);
  if (query.length) {
    const neural = await crossEncoder(contextualQuery, pool.map((item) => item.document));
    if (neural) {
      pool.forEach((item, index) => { item.score = neural.get(index)!; });
      pool.sort((a, b) => b.score - a.score);
    }
  }
  if (selected) pool.unshift(selected);

  const publishers = new Set<string>();
  const seen = new Set<string>();
  const evidence: Evidence[] = [];
  for (const item of pool) {
    const key = (item.evidence.summary || item.evidence.title).trim().toLowerCase();
    if (!key || seen.has(key) || publishers.has(item.publisher)) continue;
    publishers.add(item.publisher);
    seen.add(key);
    evidence.push(item.evidence);
    if (evidence.length === 6) break;
  }
  return evidence;
}
