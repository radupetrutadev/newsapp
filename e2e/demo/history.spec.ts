import type { Page } from "@playwright/test";
import { expect, test } from "../support/test";
import { open, storyCard } from "../support/page";

/** The headlines in "For you", in order, and whether each story has full coverage. */
async function forYou(page: Page) {
  await open(page, "/");
  const cards = page.getByRole("main").locator("article");
  await expect(cards.first()).toBeVisible();
  return cards.evaluateAll((articles) =>
    articles.map((article) => ({
      title: article.querySelector(":scope > a[aria-label]")?.getAttribute("aria-label") ?? "",
      covered: article.textContent?.includes("Full coverage") ?? false,
    })),
  );
}

test("For you learns from the stories opened in this browser, unless that's off", async ({ page }) => {
  const before = await forYou(page);
  const index = before.findIndex((story, at) => at >= 2 && story.title && !story.covered);
  const [read, next] = [before[index].title, before[index + 1].title];
  const readBelowNext = async () => {
    const titles = (await forYou(page)).map((story) => story.title);
    // Read stories may sink past the first page.
    const at = titles.indexOf(read);
    return at === -1 || at > titles.indexOf(next);
  };

  await page.getByRole("main").getByRole("link", { name: read, exact: true }).click();
  // The feed card has the same headline, so wait for the story page itself.
  await expect(page).toHaveURL(/\/article\//);
  await expect(page.getByRole("heading", { level: 1, name: read })).toBeVisible();
  expect(await readBelowNext()).toBe(true);

  await open(page, "/settings");
  await page.getByRole("switch", { name: "Learn from what you read" }).click();
  expect(await readBelowNext()).toBe(false);

  const history = () => page.evaluate(() => localStorage.getItem("pulse:history:v1"));
  const paused = await history();
  await open(page, "/article/climate-summit-methane-deal");
  expect(await history()).toBe(paused);

  await open(page, "/settings");
  await page.getByRole("switch", { name: "Learn from what you read" }).click();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("Reading history cleared")).toBeVisible();
  expect(await readBelowNext()).toBe(false);
});

test("readers can see the reason, follow a topic and refresh their recommendations", async ({ page }) => {
  await open(page, "/");
  const markets = storyCard(page, "Markets rally as inflation cools for a fourth straight month");
  await markets.getByText("Why this story?").click();
  await expect(markets.getByText(/when it was published/)).toBeVisible();
  await markets.getByRole("button", { name: "Follow", exact: true }).click();
  await page.getByRole("button", { name: "Refresh For you" }).click();
  await expect(page.getByText("For you updated")).toBeVisible();
  await expect(markets.getByText(/You follow Business/)).toBeVisible();
  await page.getByRole("link", { name: "Feed settings", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Learn from what you read" })).toBeVisible();
});

test("a recent read explains a related recommendation without putting history in the URL", async ({ page }) => {
  await open(page, "/article/smartphone-chips-two-day-battery");
  const request = page.waitForRequest((req) => req.url().includes("/api/feed?feed=for-you"));
  await open(page, "/");
  const feed = await request;
  expect(feed.method()).toBe("POST");
  expect(feed.url()).not.toContain("read=");
  const ai = storyCard(page, "Open-source AI model matches top proprietary systems on reasoning benchmarks");
  await ai.getByText("Why this story?").click();
  await expect(ai.getByText(/reading about Technology/)).toBeVisible();
  await expect(page.getByText(/reading now/)).toHaveCount(0);
});

test("Show fewer moves the topic down until restored from settings", async ({ page }) => {
  const title = "Markets rally as inflation cools for a fourth straight month";
  const initial = await forYou(page);
  const markets = storyCard(page, title);
  await markets.getByText("Why this story?").click();
  await markets.getByRole("button", { name: "Show fewer Business stories" }).click();
  await expect(markets.getByRole("button", { name: "Restore Business" })).toBeVisible();
  const reduced = await forYou(page);
  const position = (stories: typeof initial) => stories.findIndex((story) => story.title === title);
  expect(position(reduced)).toBeGreaterThan(position(initial));
  await open(page, "/settings");
  await page.getByRole("button", { name: "Restore Business" }).click();
  expect(position(await forYou(page))).toBe(position(initial));
});
