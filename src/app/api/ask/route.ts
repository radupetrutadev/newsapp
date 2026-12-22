import { NextResponse, type NextRequest } from "next/server";
import { answerQuestion, parseQuestion } from "@/lib/ask/answer";
import { retrieveEvidence } from "@/lib/ask/retrieve";
import { MAX_QUESTION_LENGTH } from "@/lib/ask/types";
import { embeddingConfig } from "@/lib/search/openai";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const MAX_BYTES = 16_384;
const headers = { "Cache-Control": "private, no-store" };

function failure(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers });
}

// Enforce the size even for chunked bodies with no Content-Length.
async function readQuestion(request: NextRequest) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(MAX_BYTES);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, length);
    length += value.length;
  }
  return parseQuestion(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))));
}

// Demo has no identities or paid requests. Bound the in-memory simulation per server.
const demoUsage = new Map<string, number[]>();
const DAY = 86_400_000;

function reserveDemo(id: string) {
  const now = Date.now();
  const recent = (demoUsage.get(id) ?? []).filter((at) => at > now - DAY);
  const retryAt = Math.max((recent[4] ?? 0) + 60_000, (recent[29] ?? 0) + DAY);
  if (retryAt > now) return Math.ceil((retryAt - now) / 1000);
  if (demoUsage.size >= 1000 && !demoUsage.has(id)) {
    for (const [key, times] of demoUsage) if (times[0] <= now - DAY) demoUsage.delete(key);
    if (demoUsage.size >= 1000) return 60;
  }
  demoUsage.set(id, [now, ...recent]);
  return 0;
}

export async function POST(request: NextRequest) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return failure(403, "Use Ask Pulse on this site.");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return failure(415, "Expected a JSON question.");
  }
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return failure(413, "Question too large.");
  const question = await readQuestion(request).catch(() => null);
  if (!question || request.nextUrl.search) {
    return failure(400, "Send a question of up to " + MAX_QUESTION_LENGTH + " characters.");
  }

  try {
    let demoId: string | undefined;
    let retryAfter: number;
    const client = isSupabaseConfigured() ? await createClient() : null;
    if (client) {
      const { data: session } = await client.auth.getClaims();
      if (!session?.claims.sub || session.claims.is_anonymous) return failure(401, "Sign in to ask Pulse.");
      const { data, error } = await client.rpc("reserve_ask_pulse", {});
      // Fail closed, even if a deployment is missing the quota migration.
      if (error || data === null || !Number.isInteger(data) || data < 0) {
        return failure(503, "Couldn’t check your question limit. Please try again later.");
      }
      retryAfter = data;
    } else {
      const cookie = request.cookies.get("pulse-ask-demo")?.value;
      demoId = cookie && demoUsage.has(cookie) ? cookie : crypto.randomUUID();
      retryAfter = reserveDemo(demoId);
    }
    if (retryAfter > 0) {
      return NextResponse.json(
        { error: "Question limit reached." },
        { status: 429, headers: { ...headers, "Retry-After": String(retryAfter) } },
      );
    }

    const config = demoId ? null : embeddingConfig();
    const evidence = await retrieveEvidence(question, config, client);
    const answer = await answerQuestion(question, evidence, config);
    const response = NextResponse.json(answer, { headers });
    if (demoId) {
      response.cookies.set("pulse-ask-demo", demoId, { httpOnly: true, sameSite: "strict", path: "/api/ask", maxAge: 86400 });
    }
    return response;
  } catch {
    return failure(503, "Pulse couldn’t answer this time. Please try again later.");
  }
}
