import { onePerEvent } from "@/lib/coverage";
import type { Article, Recommendation } from "@/lib/types";

/** Mirror public.for_you_feed. Newest read first, one vote per event. */
export const HISTORY_SIZE = 50;

const eventId = (story: Article) => story.coverage?.clusterId ?? story.id;

export interface ReadingHistory {
  events: ReadonlySet<string>;
  topics: ReadonlyMap<string, number>;
  sources: ReadonlyMap<string, number>;
  tags: ReadonlyMap<string, number>;
}

export function readingHistory(
  readIds: readonly string[],
  stories: readonly Article[],
  engagedIds: readonly string[] = [],
): ReadingHistory {
  const byId = new Map(stories.map((story) => [story.id, story]));
  const recent = [...new Set(readIds)].flatMap((id) => byId.get(id) ?? []).slice(0, HISTORY_SIZE);
  const engaged = new Set(engagedIds);
  const events = new Set<string>();
  const topics = new Map<string, number>();
  const sources = new Map<string, number>();
  const tags = new Map<string, number>();
  let total = 1; // One neutral read keeps a single click from dominating.

  for (const story of recent) {
    if (events.has(eventId(story))) continue;
    // Halve the weight every eight events. A like, save or repost doubles it once.
    const weight = 2 ** (-events.size / 8) * (engaged.has(story.id) ? 2 : 1);
    events.add(eventId(story));
    total += weight;
    const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + weight);
    add(topics, story.category);
    add(sources, story.source.id);
    for (const tag of new Set(story.tags.map((tag) => tag.toLowerCase()))) {
      if (tag) add(tags, tag);
    }
  }
  for (const map of [topics, sources, tags]) {
    for (const [key, weight] of map) map.set(key, weight / total);
  }
  return { events, topics, sources, tags };
}

/** The database also blends in semantic similarity when embeddings exist. */
function match(article: Article, followed: boolean, history?: ReadingHistory): {
  lift: number;
  recommendation: Recommendation;
} {
  const fallback = followed ? "followed" : "recent";
  if (!history) return { lift: 0, recommendation: fallback };
  if (history.events.has(eventId(article))) return { lift: -0.75, recommendation: "read" };

  const topic = history.topics.get(article.category) ?? 0;
  const source = history.sources.get(article.source.id) ?? 0;
  const tag = Math.max(0, ...article.tags.map((tag) => history.tags.get(tag.toLowerCase()) ?? 0));
  const lift = Math.min(1.5, topic + 0.35 * source + 1.25 * tag);
  const recommendation = tag ? "tag" : topic ? "topic" : source ? "source" : fallback;
  return { lift, recommendation };
}

function score(article: Article, asOf: number, topics: readonly string[], history?: ReadingHistory) {
  const { likes, reposts, comments, views } = article.stats;
  const hours = Math.max((asOf - Date.parse(article.publishedAt)) / 3_600_000, 0);
  const followed = topics.includes(article.category);
  const engagement = 1 + Math.log(1 + likes + 2 * reposts + 3 * comments + views / 20);
  const coverage = 1 + 0.5 * Math.log(Math.max(article.coverage?.sources ?? 1, 1));
  const base = ((followed ? 2 : 1) * engagement * coverage) / Math.pow(hours + 2, 1.5);
  const { lift, recommendation } = match(article, followed, history);
  return { base, lift, recommendation, rank: base * (1 + lift) };
}

export function storyRank(article: Article, asOf: number, topics: readonly string[], history?: ReadingHistory) {
  return score(article, asOf, topics, history).rank;
}

/** Taper extra boosts after two stories in a topic so other interests can surface. */
export function rankForYou(
  stories: Article[],
  asOf: number,
  topics: readonly string[],
  history: ReadingHistory | undefined,
  allTopics: boolean,
  reducedTopics: readonly string[] = [],
): Article[] {
  const scores = new Map(stories.map((article) => {
    const reduced = allTopics && reducedTopics.includes(article.category);
    const current = score(article, asOf, reduced ? [] : topics, history);
    if (reduced) {
      // Explicit feedback takes priority over follows and learned interests.
      current.lift = Math.min(0, current.lift);
      current.rank = current.base * 0.3 * (1 + current.lift);
      current.recommendation = "reduced";
    }
    return [article, current];
  }));
  const compare = (a: Article, b: Article) =>
    scores.get(b)!.rank - scores.get(a)!.rank ||
    Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
    b.id.localeCompare(a.id);
  const ranked = onePerEvent([...stories].sort(compare));
  if (allTopics && history) {
    const count = new Map<string, number>();
    for (const article of ranked) {
      const current = scores.get(article)!;
      const position = (count.get(article.category) ?? 0) + 1;
      count.set(article.category, position);
      if (position > 2 && current.lift > 0) {
        current.rank = current.base * (1 + current.lift / (1 + 0.2 * (position - 2)));
      }
    }
    ranked.sort(compare);
  }
  return ranked.map((article) => ({ ...article, recommendation: scores.get(article)!.recommendation }));
}
