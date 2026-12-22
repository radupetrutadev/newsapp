import { open } from "../support/page";
import { expect, test } from "../support/test";

test("Ask Pulse opens beside the dock, accepts a question and links to the evidence", async ({ page }) => {
  await open(page, "/");
  const button = page.getByRole("button", { name: "Ask Pulse", exact: true });
  await expect(button).toHaveText("?");
  const box = (await button.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.width).toBe(box.height);
  expect(viewport.width - box.x - box.width).toBeLessThan(32);
  expect(viewport.height - box.y - box.height).toBeLessThan(32);
  if (viewport.width < 768) {
    const dock = (await page.getByRole("navigation", { name: "Primary" }).boundingBox())!;
    expect(dock.x + dock.width).toBeLessThan(box.x);
  }
  await button.click();

  const dialog = page.getByRole("dialog", { name: "Ask Pulse" });
  const input = dialog.getByRole("textbox", { name: "Ask a question" });
  await expect(input).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Send question" })).toBeDisabled();
  await input.fill("What was agreed at the methane summit?");
  await input.press("Enter");
  await expect(dialog.getByText("Local brief")).toBeVisible();
  await expect(dialog.getByText(/delegates from 140 countries/)).toBeVisible();
  await dialog.getByRole("link", { name: /Climate summit reaches/ }).click();
  await expect(page).toHaveURL(/article\/climate-summit-methane-deal$/);
  await expect(dialog).toBeHidden();
  await button.click();
  await expect(dialog.getByRole("button", { name: "This story", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Summarize this story" }).click();
  await dialog.getByRole("button", { name: "Send question" }).click();
  await expect(dialog.getByText("Local brief")).toBeVisible();
  await expect(dialog.getByRole("listitem")).toHaveCount(3);
  await dialog.getByRole("button", { name: "All news" }).click();
  await dialog.getByRole("button", { name: "What are the latest headlines?" }).click();
  await input.press("Enter");
  await expect(dialog.getByText("Local brief")).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Open-source AI model/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});

test("follow-ups use story details and New chat clears the conversation", async ({ page }) => {
  await open(page, "/");
  await page.getByRole("button", { name: "Ask Pulse", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ask Pulse" });
  const input = dialog.getByRole("textbox");
  await input.fill("What did the lunar lander find?");
  await input.press("Enter");
  await expect(dialog.getByText("Local brief")).toBeVisible();
  await input.fill("How much battery life does it have left?");
  await input.press("Enter");
  await expect(dialog.getByText(/two weeks of battery life/)).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "What did the lunar lander find?" })).toBeVisible();
  await dialog.getByRole("button", { name: "New chat" }).click();
  await expect(input).toBeFocused();
  await expect(dialog.getByText(/two weeks of battery life/)).toHaveCount(0);
  await input.fill("What about it?");
  await input.press("Enter");
  await expect(dialog.getByText(/couldn’t find enough coverage/)).toBeVisible();
});

test("questions are bounded and extra settings rejected before spending quota", async ({ request }) => {
  const ask = (data: unknown) => request.post("/api/ask", { data });
  for (const data of [{ question: " " }, { question: "a".repeat(201) }, { question: "News", model: "other" }]) {
    expect((await ask(data)).status()).toBe(400);
  }
  expect((await ask({ question: "a".repeat(16384) })).status()).toBe(413);
  for (let i = 0; i < 5; i++) {
    const response = await ask({ question: "purple elephant parade" });
    expect(response.status()).toBe(200);
    expect((await response.json()).kind).toBe("insufficient");
  }
  const rejected = await ask({ question: "Climate" });
  expect(rejected.status()).toBe(429);
  expect(Number(rejected.headers()["retry-after"])).toBeGreaterThan(0);
});
