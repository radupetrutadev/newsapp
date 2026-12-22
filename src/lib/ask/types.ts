export const MAX_QUESTION_LENGTH = 200;
export const MAX_HISTORY = 3;
export const MAX_CONTEXT_ANSWER = 500;

/** Untrusted conversational context, never a source of facts or links. */
export interface AskTurn {
  question: string;
  answer: string;
  slugs: string[];
}

export interface AskRequest {
  question: string;
  articleSlug?: string;
  history?: AskTurn[];
}

export interface AskSource {
  title: string;
  publisher: string;
  slug: string;
  publishedAt: string;
}

export interface Evidence extends AskSource {
  summary: string;
  passages: string[];
}

export interface AskResult {
  kind: "answer" | "local" | "insufficient";
  paragraphs: { text: string; sourceIds: number[] }[];
  sources: AskSource[];
}
