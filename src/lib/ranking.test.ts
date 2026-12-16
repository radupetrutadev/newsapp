import { describe, expect, it } from "vitest";
import { mockSources } from "./mock/sources";
import { rankForYou, readingHistory, storyRank } from "./ranking";
import type { Article, ArticleStats } from "./types";

const now = Date.parse("2026-10-26T12:00:00Z");
const noEngagement: ArticleStats = { likes: 0, reposts: 0, comments: 0, views: 0 };

function story(
  hoursAgo: number,
  stats: Partial<ArticleStats> = {},
  category: Article["category"] = "tech",
  sources = 1,
): Article {
  return {
    id: "a",
    slug: "a",
    source: mockSources[0],
    title: "",
    summary: "",
    body: [],
    imageUrl: null,
    videoUrl: null,
    url: null,
    category,
    tags: [],
    isBreaking: false,
    isSensitive: false,
    readTimeMinutes: 3,
    stats: { ...noEngagement, ...stats },
    coverage: sources > 1 ? { clusterId: "c", stories: sources, sources } : null,
    publishedAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
  };
}

describe("storyRank", () => {
  it("matches the formula in public.for_you_feed", () => {
    // Same inputs as a query against the migration's expression.
    const article = story(3, { likes: 100, reposts: 10, comments: 5, views: 2_000 });
    expect(storyRank(article, now, ["tech"])).toBeCloseTo(1.1562853848929946, 12);
    expect(storyRank(story(0), now, [])).toBeCloseTo(0.3535533905932738, 12);
    const covered = story(3, { likes: 100, reposts: 10, comments: 5, views: 2_000 }, "tech", 3);
    expect(storyRank(covered, now, ["tech"])).toBeCloseTo(1.79144005141838, 12);
  });

  it("ranks newer stories higher", () => {
    expect(storyRank(story(1), now, [])).toBeGreaterThan(storyRank(story(5), now, []));
  });

  it("doubles stories in followed topics", () => {
    const article = story(2, { likes: 40 });
    expect(storyRank(article, now, ["tech"])).toBeCloseTo(2 * storyRank(article, now, ["sports"]), 12);
  });

  it("lifts engaging stories, with diminishing returns", () => {
    const quiet = storyRank(story(4), now, []);
    const liked = storyRank(story(4, { likes: 1_000 }), now, []);
    const viral = storyRank(story(4, { likes: 100_000 }), now, []);
    expect(liked).toBeGreaterThan(quiet);
    expect(viral - liked).toBeLessThan(liked - quiet);
  });

  it("lifts stories more publishers cover, with diminishing returns", () => {
    const [one, two, three] = [1, 2, 3].map((sources) => storyRank(story(2, { likes: 40 }, "tech", sources), now, []));
    expect(two).toBeCloseTo(one * (1 + 0.5 * Math.log(2)), 12);
    expect(three - two).toBeLessThan(two - one);
  });

  it("treats stories dated in the future as brand new", () => {
    expect(storyRank(story(-2), now, [])).toBe(storyRank(story(0), now, []));
  });

  it("sinks stories the reader has read and lifts the topics they read", () => {
    const sport = { ...story(2, { likes: 40 }, "sports"), id: "sport" };
    const tech = { ...story(2, { likes: 40 }, "tech"), id: "tech" };
    const read = { ...story(2, { likes: 40 }, "sports"), id: "read" };
    const other = { ...story(5, {}, "sports"), id: "other" };
    // Two of the three stories read were sports; "gone" is no longer stored, and repeats count once.
    const history = readingHistory(["read", "gone", "other", "tech", "other"], [sport, tech, read, other]);

    const second = 2 ** (-1 / 8);
    const total = 2 + second + second ** 2;
    expect(history.topics.get("sports")).toBeCloseTo((1 + second) / total, 12);
    expect(storyRank(read, now, [], history)).toBeCloseTo(storyRank(read, now, []) * 0.25, 12);
    const lift = (1 + second + 0.35 * (total - 1)) / total;
    expect(storyRank(sport, now, [], history)).toBeCloseTo(storyRank(sport, now, []) * (1 + lift), 12);
    expect(storyRank(tech, now, [], history)).toBe(storyRank(tech, now, []) * 0.25);
  });

  it("counts a covered event once and demotes every publisher's take", () => {
    const first = story(2, {}, "world", 2);
    const second = { ...first, id: "other" };
    const history = readingHistory(["other", "a"], [first, second]);
    expect(history.topics.get("world")).toBe(0.5);
    expect(storyRank(first, now, [], history)).toBe(storyRank(first, now, []) / 4);
    expect(rankForYou([first, second], now, [], history, true)).toMatchObject([{ recommendation: "read" }]);
  });

  it("learns faster from recent and engaged reads, with no boost after clearing", () => {
    const past = [story(1), { ...story(2, {}, "science"), id: "b" }];
    const ids = ["a", "b"];
    const history = readingHistory(ids, past);
    expect(history.topics.get("tech")!).toBeGreaterThan(history.topics.get("science")!);
    const engaged = readingHistory(ids, past, ["b", "b"]);
    expect(engaged.topics.get("science")!).toBeGreaterThan(engaged.topics.get("tech")!);
    expect(readingHistory([], past, ["b"]).topics.size).toBe(0);
  });

  it("matches tags across topics and sources without counting duplicate tags twice", () => {
    const read = { ...story(1), tags: ["Moon", "MOON"] };
    const candidate = { ...story(1, {}, "science"), id: "b", tags: ["moon"], source: mockSources[1] };
    const history = readingHistory(["a"], [read]);
    expect(storyRank(candidate, now, [], history)).toBeCloseTo(storyRank(candidate, now, []) * 1.625);
    expect(rankForYou([candidate], now, [], history, true)[0].recommendation).toBe("tag");
  });

  it("leaves room for discovery after the top two personalized stories", () => {
    const history = readingHistory(["a"], [story(1)]);
    const tech = ["b", "c", "d"].map((id) => ({ ...story(1), id }));
    const other = { ...story(0.2, {}, "sports"), id: "e", source: mockSources[1] };
    const mixed = rankForYou([...tech, other], now, [], history, true);
    expect(mixed.map((a) => a.id)).toEqual(["d", "c", "e", "b"]);
    expect(rankForYou(tech, now, [], history, false)).toHaveLength(3);
  });

  it("respects Show fewer even for a followed topic, without hiding stories or affecting topic browsing", () => {
    const past = story(2);
    const tech = { ...story(1), id: "tech" };
    const sports = { ...story(1, {}, "sports"), id: "sports" };
    const history = readingHistory(["a"], [past]);
    const ranked = rankForYou([tech, sports], now, ["tech"], history, true, ["tech"]);
    expect(ranked.map((a) => a.id)).toEqual(["sports", "tech"]);
    expect(ranked[1].recommendation).toBe("reduced");
    expect(rankForYou([tech], now, ["tech"], history, false, ["tech"])[0].recommendation).toBe("topic");
    expect(rankForYou([tech, sports], now, ["tech"], undefined, true, ["tech"])[1].id).toBe("tech");
  });
});
