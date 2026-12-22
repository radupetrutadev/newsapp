import "server-only";
import { onePerEvent } from "@/lib/coverage";
import { getArticle, getCoverage, getLatestArticles } from "@/lib/data";
import { mapArticle, type ArticleRow } from "@/lib/data/mappers";
import { getMockFeed } from "@/lib/data/mock-feed";
import { embed, toVector, type EmbeddingConfig } from "@/lib/search/openai";
import type { createClient } from "@/lib/supabase/server";
import type { Article } from "@/lib/types";
import { keywords, matchesQuery, rerank } from "./rerank";
import type { AskRequest, Evidence } from "./types";

type Client = Awaited<ReturnType<typeof createClient>>;

async function search(question: string, config: EmbeddingConfig | null, client: Client | null): Promise<Article[]> {
  const words = keywords(question);
  if (!client) {
    return (await getMockFeed()).filter((story) =>
      matchesQuery(words, [story.title, story.summary, story.category, ...story.tags, ...story.body].join(" ")),
    );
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
  const { data, error } = await client.rpc("search_articles", {
    query: words.slice(0, 6).join(" ") || question,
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

export async function retrieveEvidence(
  request: AskRequest, config: EmbeddingConfig | null, client: Client | null,
): Promise<Evidence[]> {
  const { question, articleSlug, history = [] } = request;
  const roundup = !articleSlug && !keywords(question).length && /\b(latest|news|headlines?|today|breaking)\b/i.test(question);
  const last = history.at(-1);
  const followUp = last && !roundup && (
    !keywords(question).length ||
    /\b(it|its|this|that|those|these|they|their|them|he|she|his|her|there|then|else|same|more|next)\b|^(and|why|when|what about|how much|how many)\b/i.test(question)
  );
  const previous = followUp && !articleSlug ? last.slugs : [];
  // Re-read public stories. A prior answer can never provide evidence.
  const priorStories = await Promise.all(previous.map(getArticle));
  const context = followUp ? [last.question, priorStories[0]?.title?.slice(0, 220)].filter(Boolean) : [];
  const query = [question, ...context].join("\n");
  const stories = articleSlug ? await coverage(articleSlug)
    : roundup ? onePerEvent(await getLatestArticles(16))
    : await search(query, config, client);

  const candidates = new Map<string, Article>();
  for (const story of [...priorStories, ...stories]) {
    if (story) candidates.set(story.slug, story);
  }

  if (client && (candidates.size || !articleSlug)) {
    const { data, error } = await client.rpc("ask_body_matches", {
      keywords: keywords(query).slice(0, 12),
      candidate_ids: Array.from(candidates.values(), (story) => story.id),
      discover: !articleSlug && !roundup,
    });
    if (error) throw new Error("Passage retrieval failed");
    for (const row of data as (ArticleRow & { passages: string[] })[]) {
      const story = mapArticle(row, new Date().toISOString());
      if ((articleSlug || roundup) && !candidates.has(story.slug)) continue;
      story.body = [...story.body, ...row.passages];
      candidates.set(story.slug, story);
    }
  }
  return rerank(request, [...candidates.values()], query, previous);
}
