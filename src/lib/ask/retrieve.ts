import "server-only";
import { onePerEvent } from "@/lib/coverage";
import { getArticle, getCoverage, getLatestArticles } from "@/lib/data";
import { mapArticle, type ArticleRow } from "@/lib/data/mappers";
import { getMockFeed } from "@/lib/data/mock-feed";
import { terms } from "@/lib/ingest/cluster";
import { embed, toVector, type EmbeddingConfig } from "@/lib/search/openai";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createPublicClient } from "@/lib/supabase/server";
import type { Article } from "@/lib/types";
import type { AskRequest, Evidence } from "./types";

const filler = new Set("ask pulse tell please happening happen happened know explain summarize headline story coverage compare".split(" "));

/** Keep the original question for semantic search. Full-text search requires
 * every term, so omit question words and common conversational filler there. */
async function search(question: string, config: EmbeddingConfig | null): Promise<Article[]> {
  const keywords = [...new Set(terms(question).filter((word) => !filler.has(word)))];
  if (!keywords.length && /\b(latest|news|headlines?|today|breaking)\b/i.test(question)) {
    return onePerEvent(await getLatestArticles(16));
  }
  if (!isSupabaseConfigured()) {
    const stories = await getMockFeed();
    return stories
      .map((story) => {
        const words = new Set(terms([story.title, story.summary, story.category, ...story.tags].join(" ")));
        const score = keywords.filter((keyword) => words.has(keyword)).length;
        return { story, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ story }) => story);
  }

  // Keep private questions out of searchPage's shared query cache.
  let vector = null;
  if (config) {
    try {
      const [embedding] = await embed([question], config);
      vector = toVector(embedding);
    } catch {
      // The database can still search the words.
    }
  }
  const now = new Date().toISOString();
  const { data, error } = await createPublicClient().rpc("search_articles", {
    query: keywords.slice(0, 6).join(" ") || question,
    query_embedding: vector,
    as_of: now,
    page_offset: 0,
    page_size: 16,
  });
  if (error) throw new Error("Story retrieval failed");
  return (data as ArticleRow[]).map((article) => mapArticle(article, now));
}

async function coverage(slug: string): Promise<Article[]> {
  const story = await getArticle(slug);
  if (!story) return [];
  const others = story.coverage ? await getCoverage(story.coverage.clusterId) : [];
  return [story, ...others.toReversed()];
}

/** Short, bounded input. Prefer distinct publishers and avoid repeating identical wire copy. */
export async function retrieveEvidence(request: AskRequest, config: EmbeddingConfig | null): Promise<Evidence[]> {
  const stories = request.articleSlug ? await coverage(request.articleSlug) : await search(request.question, config);
  const publishers = new Set<string>();
  const seen = new Set<string>();
  const evidence: Evidence[] = [];
  for (const story of stories) {
    const key = (story.summary || story.title).trim().toLowerCase();
    if (!key || seen.has(key) || publishers.has(story.source.id)) continue;
    publishers.add(story.source.id);
    seen.add(key);
    evidence.push({
      title: story.title.slice(0, 220),
      summary: story.summary.slice(0, 400),
      publisher: story.source.name.slice(0, 80),
      publishedAt: story.publishedAt,
      slug: story.slug,
    });
    if (evidence.length === 6) break;
  }
  return evidence;
}
