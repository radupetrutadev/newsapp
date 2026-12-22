import { open } from "../support/page";
import { admin, clientFor, expect, test } from "../support/supabase";

const data = { question: "Summarize this story", articleSlug: "climate-summit-methane-deal" };

test("only signed-in readers can ask Pulse, with no model selection", async ({ request, signedIn }) => {
  expect((await request.post("/api/ask", { data })).status()).toBe(401);
  const { page } = await signedIn("Pulse Reader");
  expect((await page.request.post("/api/ask", { data: { ...data, model: "another" } })).status()).toBe(400);
  await open(page, "/article/" + data.articleSlug);
  await page.getByRole("button", { name: "Ask Pulse", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ask Pulse" });
  await dialog.getByRole("textbox").fill(data.question);
  await dialog.getByRole("button", { name: "Send question" }).click();
  await expect(dialog.getByText("AI answer")).toBeVisible();
  await expect(dialog.getByText(/delegates from 140 countries/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Source 1/ })).toHaveAttribute("href", "/article/" + data.articleSlug);
  await dialog.getByRole("textbox").fill("When are the progress reports due?");
  await dialog.getByRole("button", { name: "Send question" }).click();
  await expect(dialog.getByText(/progress reports are due in 18 months/)).toBeVisible();
  await expect(dialog.getByText("AI answer")).toHaveCount(2);
  await dialog.getByRole("button", { name: "All news" }).click();
  await expect(dialog.getByText("AI answer")).toHaveCount(0);
});

test("Ask Pulse searches syndicated text without publishing it in the article", async ({ signedIn }) => {
  const reader = await signedIn("Passage Reader");
  const client = await clientFor(reader);
  const { data: source } = await admin.from("sources").select("id").limit(1).single().throwOnError();
  const slug = "test-" + crypto.randomUUID();
  const url = "https://example.test/" + slug;
  const key = "observatory" + slug.replace(/[^a-z]/g, "");
  const passage = "The " + key + " opened on Thursday.";
  await admin.from("articles").insert({
    source_id: source.id, title: "Opening ceremony", summary: "Visitors arrived.", category: "science", slug, url,
  }).throwOnError();
  try {
    const items = [{ url, source_id: source.id, passages: [passage] }];
    expect((await client.rpc("save_ask_documents", { items })).error).toBeTruthy();
    await admin.rpc("save_ask_documents", { items }).throwOnError();
    expect((await client.from("ask_documents").select("passages")).error).toBeTruthy();
    const response = await reader.page.request.post("/api/ask", { data: { question: "What about " + key + "?" } });
    expect(response.status()).toBe(200);
    const answer = await response.json();
    expect(answer.paragraphs[0].text).toBe(passage);
    expect(answer.sources[0].slug).toBe(slug);
    const { data: row } = await client.from("articles").select("body").eq("slug", slug).single().throwOnError();
    expect(row.body).toEqual([]);
  } finally {
    await admin.from("articles").delete().eq("slug", slug).throwOnError();
  }
});

test("parallel questions share an account limit and cannot reset it", async ({ signedIn }) => {
  const reader = await signedIn("First Reader");
  const other = await signedIn("Second Reader");
  const ask = () => reader.page.request.post("/api/ask", { data });
  const results = await Promise.all(Array.from({ length: 7 }, ask));
  expect(results.filter((r) => r.status() === 200)).toHaveLength(5);
  expect(results.filter((r) => r.status() === 429)).toHaveLength(2);
  const client = await clientFor(reader);
  const { error } = await client.from("ask_pulse_usage").delete().eq("user_id", reader.id);
  expect(error).toBeTruthy();
  const limited = await ask();
  expect(limited.status()).toBe(429);
  expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
  expect((await other.page.request.post("/api/ask", { data })).status()).toBe(200);
});

test("the 24-hour limit also applies to questions across all news", async ({ signedIn }) => {
  const reader = await signedIn("Daily Reader");
  const now = Date.now();
  const requests = Array.from({ length: 30 }, (_, i) => new Date(now - (i + 1) * 120_000).toISOString());
  const { error } = await admin.from("ask_pulse_usage").insert({ user_id: reader.id, requests });
  if (error) throw error;
  const response = await reader.page.request.post("/api/ask", { data: { question: "What is the methane deal?" } });
  expect(response.status()).toBe(429);
  expect(Number(response.headers()["retry-after"])).toBeGreaterThan(22 * 3600);
});
