import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockArticles } from "@/lib/mock/articles";
import { mockSources } from "@/lib/mock/sources";
import type { Article } from "@/lib/types";
import { localBrief } from "./local";
import { rerank } from "./rerank";

function story(index: number, body: string[]): Article {
  const mock = mockArticles[index];
  return {
    ...mock,
    source: mockSources.find((source) => source.id === mock.sourceId)!,
    title: "Headline " + index,
    summary: "Overview " + index,
    publishedAt: "2026-01-02T03:04:05Z",
    body,
    videoUrl: null,
    isSensitive: false,
    coverage: null,
  };
}

const question = "What did the spectrometer find?";
const lead = story(0, ["The mission has concluded."]);
const detail = story(1, ["A routine observation. ".repeat(600) + "The spectrometer found ice."]);
const third = story(2, ["The mission ended on Thursday."]);
const api = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", api);
  vi.stubEnv("ASK_RERANK_URL", "");
  vi.stubEnv("ASK_RERANK_MODEL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Ask Pulse ranking", () => {
  it("finds details at the end of long stories before applying the publisher limit", async () => {
    const duplicate = { ...lead, source: detail.source };
    const results = await rerank({ question }, [duplicate, third, detail], question, []);
    expect(results.map(({ slug }) => slug)).toEqual([detail.slug, third.slug]);
    expect(results[0].passages).toHaveLength(3);
    expect(results[0].passages.join(" ")).toContain("The spectrometer found ice.");
    expect(results[0].passages.every((text) => text.length <= 640)).toBe(true);
    expect(api).not.toHaveBeenCalled();
  });

  it("uses cross-encoder scores after pinning the selected story and falls back on invalid scores", async () => {
    vi.stubEnv("ASK_RERANK_URL", "http://127.0.0.1:8080/rerank");
    vi.stubEnv("ASK_RERANK_MODEL", "cross-encoder");
    const rank = () => rerank({ question, articleSlug: lead.slug }, [lead, third, detail], question, []);
    api.mockResolvedValueOnce(Response.json({ results: [
      { index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 },
    ] }));
    expect((await rank()).map(({ slug }) => slug)).toEqual([lead.slug, third.slug, detail.slug]);
    const [url, options] = api.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8080/rerank");
    const body = JSON.parse(String(options?.body));
    expect(body.model).toBe("cross-encoder");
    expect(body.documents[0]).toContain("spectrometer");
    expect(body.documents).toHaveLength(2);
    api.mockResolvedValueOnce(Response.json({ results: [
      { index: 1, relevance_score: 0.9 }, { index: 1, relevance_score: 0.8 },
    ] })).mockRejectedValueOnce(new Error("offline"));
    for (let i = 0; i < 2; i++) {
      expect((await rank()).map(({ slug }) => slug)).toEqual([lead.slug, detail.slug, third.slug]);
    }
  });

  it("attributes a shared amount to both reports and declines unrelated questions", async () => {
    const question = "How much was in the fund?";
    const results = await rerank({ question }, [
      story(0, ["The fund received $12 billion."]), story(1, ["The fund is worth $12 billion."]),
    ], question, []);
    const brief = localBrief({ question }, results);
    expect(brief[0].text).toContain("$12 billion");
    expect(brief[0].text.match(/\$12 billion/g)).toHaveLength(1);
    expect(brief[0].sourceIds).toEqual([1, 2]);
    expect(localBrief({ question: "What did the spectrometer detect?" }, results)).toEqual([]);
  });
});
