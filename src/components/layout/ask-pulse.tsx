"use client";

import { ArrowUp, ArrowUpRight, LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { LogoMark } from "@/components/ui/logo";
import { TimeAgo } from "@/components/ui/time-ago";
import { MAX_QUESTION_LENGTH, type AskResult } from "@/lib/ask/types";
import { useEngagementStatus } from "@/lib/store/engagement";
import { WithPathname } from "./current-path";

export function AskPulse() {
  return <WithPathname component={Launcher} />;
}

function Launcher({ pathname }: { pathname: string | null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const status = useEngagementStatus();
  const [open, setOpen] = useState(false);
  const slug = pathname?.match(/^\/article\/([a-z0-9-]+)$/)?.[1];
  const signedOut = status === "signed-out";

  function show() {
    setOpen(true);
    dialog.current?.showModal();
    input.current?.focus();
  }

  return (
    <>
      <button
        type="button"
        aria-label="Ask Pulse"
        title="Ask Pulse"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={show}
        className="fixed right-3 bottom-[calc(20px+env(safe-area-inset-bottom))] z-40 grid size-12 place-items-center rounded-full bg-accent font-display text-[28px] leading-none font-bold text-on-accent shadow-xl ring-4 ring-background/70 transition hover:bg-accent-hover active:scale-95 md:right-6 md:bottom-6 md:size-14 md:text-[32px]"
      >
        ?
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="ask-pulse-title"
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current.close();
        }}
        className="fixed inset-auto right-3 bottom-[calc(12px+env(safe-area-inset-bottom))] m-0 w-[calc(100%-24px)] max-w-[410px] rounded-3xl border border-border-strong bg-surface p-0 text-foreground shadow-2xl backdrop:bg-background/65 backdrop:backdrop-blur-xs md:right-6 md:bottom-6"
      >
        <div className="flex max-h-[calc(100dvh-40px-env(safe-area-inset-bottom))] flex-col">
          <div className="flex shrink-0 items-center gap-2.5 border-b border-border py-3 pr-3 pl-5">
            <LogoMark className="size-7" />
            <h2 id="ask-pulse-title" className="flex-1 font-display text-[22px] font-semibold tracking-tight">
              Ask Pulse
            </h2>
            <button
              type="button"
              aria-label="Close Ask Pulse"
              onClick={() => dialog.current?.close()}
              className="grid size-10 place-items-center rounded-full text-muted hover:bg-elevated hover:text-foreground"
            >
              <X className="size-5" />
            </button>
          </div>
          {signedOut ? (
            <div className="space-y-4 p-5">
              <p>Sign in to ask a question and see the stories behind the answer.</p>
              <Link href="/login" onClick={() => dialog.current?.close()} className="inline-block rounded-full bg-accent px-5 py-2 font-semibold text-on-accent">
                Sign in
              </Link>
            </div>
          ) : (
            <QuestionBox
              key={slug ?? "news"}
              slug={slug}
              demo={status === "local"}
              inputRef={input}
              close={() => dialog.current?.close()}
            />
          )}
        </div>
      </dialog>
    </>
  );
}

function QuestionBox({ slug, demo, inputRef, close }: {
  slug?: string;
  demo: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  close: () => void;
}) {
  const [storyOnly, setStoryOnly] = useState(Boolean(slug));
  const [draft, setDraft] = useState("");
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskResult>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!retryAt) return;
    const timeout = setTimeout(() => {
      setRetryAt(0);
      setError("");
    }, Math.max(0, retryAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [retryAt]);

  function fill(text: string) {
    setDraft(text);
    inputRef.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || retryAt || !draft.trim()) return;
    setPending(true);
    setError("");
    setQuestion(draft.trim());
    setResult(undefined);
    body.current?.scrollTo(0, 0);
    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: draft.trim(), articleSlug: storyOnly ? slug : undefined }),
      });
      const data = await response.json();
      if (response.status === 429) {
        const retry = Date.now() + (Number(response.headers.get("retry-after")) || 60) * 1000;
        setRetryAt(retry);
        setError("Question limit reached. Try again at " + new Date(retry).toLocaleTimeString() + ".");
      } else if (!response.ok) {
        setError(data.error || "Couldn’t load an answer.");
      } else {
        setResult(data);
        setDraft("");
      }
    } catch {
      setError("Couldn’t reach Pulse. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  const prompts = storyOnly
    ? ["Summarize this story", "How do publishers cover this event?"]
    : ["What are the latest headlines?", "What’s new in climate news?"];

  return (
    <>
      <div ref={body} className="min-h-0 overflow-y-auto overscroll-contain p-5" aria-live="polite">
        {slug ? (
          <div className="mb-4 flex gap-1">
            {["This story", "All news"].map((label, index) => (
              <button
                key={label}
                type="button"
                disabled={pending}
                aria-pressed={storyOnly === (index === 0)}
                onClick={() => {
                  setStoryOnly(index === 0);
                  setResult(undefined);
                  if (!retryAt) setError("");
                  inputRef.current?.focus();
                }}
                className="rounded-full bg-elevated px-3 py-1.5 text-sm font-medium text-muted aria-pressed:bg-accent/15 aria-pressed:text-accent"
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {pending || result ? (
          <>
            <h3 className="mb-3 font-display text-xl leading-6 font-semibold tracking-tight wrap-anywhere">{question}</h3>
            {pending ? (
              <p className="flex items-center gap-2 text-sm text-muted" role="status">
                <LoaderCircle className="size-4 animate-spin text-accent" /> Checking coverage…
              </p>
            ) : result ? (
              <Answer result={result} close={close} />
            ) : null}
          </>
        ) : (
          <>
            <p className="mb-4 text-[15px] leading-6 text-muted">
              {storyOnly ? "Ask about this story and other reports on the same event." : "Ask about the news and follow the sources behind each answer."}
            </p>
            <div className="space-y-2">
              {prompts.map((prompt) => (
                <button
                  type="button"
                  key={prompt}
                  onClick={() => fill(prompt)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-border-strong px-3.5 py-3 text-left text-sm hover:border-accent/60 hover:bg-surface-hover"
                >
                  {prompt} <ArrowUpRight className="size-4 shrink-0 text-accent" />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <form className="shrink-0 px-4 pb-4" onSubmit={submit}>
        {error ? <p role="alert" className="mb-3 text-sm text-danger">{error}</p> : null}
        <p className="mb-2 px-1 text-xs text-muted">
          {demo ? "Demo uses excerpts from fictional stories." : "AI answers share your question and story summaries with OpenAI. Check the sources for details."}
        </p>
        <div className="flex items-end gap-2 rounded-2xl border border-border-strong bg-background p-2 focus-within:border-accent">
          <textarea
            ref={inputRef}
            aria-label="Ask a question"
            placeholder={storyOnly ? "Ask about this story…" : "Ask about the news…"}
            maxLength={MAX_QUESTION_LENGTH}
            value={draft}
            rows={2}
            readOnly={pending}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-base leading-6 placeholder:text-muted focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Send question"
            disabled={pending || Boolean(retryAt) || !draft.trim()}
            className="grid size-10 place-items-center rounded-full bg-accent text-on-accent hover:bg-accent-hover disabled:bg-elevated disabled:text-muted"
          >
            <ArrowUp className="size-5" strokeWidth={2.5} />
          </button>
        </div>
        <div className="mt-2 flex justify-between gap-2 px-1 text-xs text-muted">
          <span>5 per minute · 30 per 24 hours</span>
          <span>{draft.length}/{MAX_QUESTION_LENGTH}</span>
        </div>
      </form>
    </>
  );
}

function Answer({ result, close }: { result: AskResult; close: () => void }) {
  if (result.kind === "insufficient") {
    return <p className="text-sm text-muted">I couldn’t find enough coverage to answer. Try a topic, name or event.</p>;
  }
  return (
    <div className="space-y-3">
      <p className="kicker text-accent">{result.kind === "answer" ? "AI answer" : "Story excerpts"}</p>
      {result.paragraphs.map(({ text, sourceIds }, index) => (
        <p key={index} className="text-[15px] leading-6 wrap-anywhere">
          {text}
          {sourceIds.map((id) => (
            <Link
              key={id}
              aria-label={"Source " + id + ", " + result.sources[id - 1].publisher}
              href={"/article/" + result.sources[id - 1].slug}
              prefetch={false}
              onClick={close}
              className="ml-1 font-mono text-xs font-medium text-accent hover:underline"
            >
              [{id}]
            </Link>
          ))}
        </p>
      ))}
      <ol className="divide-y divide-border border-t border-border">
        {result.sources.map((source, i) => (
          <li key={source.slug}>
            <Link href={"/article/" + source.slug} prefetch={false} onClick={close} className="group flex items-start gap-2 py-2.5">
              <span className="font-mono text-xs leading-5 text-accent">[{i + 1}]</span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs leading-5 text-muted">{source.publisher} · <TimeAgo iso={source.publishedAt} /></span>
                <span className="line-clamp-2 text-sm font-medium group-hover:text-accent">{source.title}</span>
              </span>
              <ArrowUpRight className="mt-1 size-4 text-muted group-hover:text-accent" />
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
