export const MAX_QUESTION_LENGTH = 200;

export interface AskRequest {
  question: string;
  articleSlug?: string;
}

export interface AskSource {
  title: string;
  publisher: string;
  slug: string;
  publishedAt: string;
}

export interface Evidence extends AskSource {
  summary: string;
}

export interface AskResult {
  kind: "answer" | "excerpts" | "insufficient";
  paragraphs: { text: string; sourceIds: number[] }[];
  sources: AskSource[];
}
