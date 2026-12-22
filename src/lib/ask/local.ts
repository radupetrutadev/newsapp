import { bm25, keywords, matchesQuery } from "./rerank";
import type { AskRequest, Evidence } from "./types";

const money = /(?:[$€£]\s?\d[\d,.]*\s*(?:billion|million|trillion|thousand|bn|m)?|\d[\d,.]*\s*(?:billion|million|trillion|thousand)?\s*(?:dollars|pounds|euros))\b/gi;
const duration = /\b(?:\d+|one|two|three|four|five|six|a|an) (?:hours?|days?|weeks?|months?|years?)\b/gi;
const date = /\b(?:20\d\d|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2})\b/gi;
const quantity = /\b\d[\d,.]*\s+(?:million |billion )?[a-z]+\b/gi;

function factPattern(question: string) {
  if (/\b(how long|how often|how soon|how much time)\b/i.test(question)) return duration;
  if (/\b(how much|cost|budget|price|amount)\b/i.test(question)) return money;
  if (/\bwhen\b/i.test(question)) return date;
  if (/\bhow many\b/i.test(question)) return quantity;
  if (/\b(percent|percentage)\b/i.test(question)) return /\b\d+(?:\.\d+)?%/g;
}

/** Offline, deterministic generation. Select supporting sentences across
 * publishers, then compose a short attributed brief or a shared figure.
 * Never fill a gap with a number, name or explanation outside the sources. */
export function localBrief(request: AskRequest, evidence: Evidence[]) {
  const { question } = request;
  const query = keywords(question);
  const pattern = factPattern(question);
  const roundup = /\b(summarize|headlines?|compare|coverage|publishers)\b/i.test(question) || (!query.length && !pattern);
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  const sentences = evidence.flatMap((story, index) => {
    const texts = [story.summary, ...story.passages].filter(Boolean);
    return (texts.length ? texts : [story.title]).flatMap((text) =>
      Array.from(segmenter.segment(text), ({ segment }) => {
        const sentence = segment.trim();
        const facts = pattern ? sentence.match(pattern) ?? [] : [];
        const fact = pattern === quantity ? facts.find((value) => matchesQuery(query, value)) : facts[0];
        return { sentence, index, fact };
      }),
    );
  });
  const scores = bm25(query, sentences.map(({ sentence }) => sentence));
  const ranked = sentences.map((item, i) => ({
    ...item, score: scores[i] * (item.fact ? 1.5 : 1) + (!query.length && item.fact ? 1 : 0),
  })).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || (!roundup && query.length && !scores.some(Boolean) &&
    !evidence.some((story) => matchesQuery(query, story.title)))) return [];

  const used = new Set<number>();
  const paragraphs: { text: string; sourceIds: number[] }[] = [];
  if (best.fact) {
    const reports = ranked.filter((item) => item.fact === best.fact && item.score >= best.score * 0.6);
    for (const item of reports) used.add(item.index);
    const publishers = [...used].map((index) => evidence[index].publisher);
    const [first, ...others] = publishers;
    const corroboration = others.length
      ? " " + new Intl.ListFormat("en").format(others) + (others.length === 1 ? " cites" : " cite") + " the same figure."
      : "";
    paragraphs.push({
      text: best.sentence.replace(/\.$/, "") + ", according to " + first + "." + corroboration,
      sourceIds: [...used].map((index) => index + 1),
    });
  }

  for (const { sentence, index, score } of ranked) {
    if (paragraphs.length === 3 || (!roundup && paragraphs.length && (!score || score < best.score * 0.5))) break;
    if (used.has(index) || paragraphs.some((paragraph) => paragraph.text.includes(sentence))) continue;
    used.add(index);
    const publisher = evidence[index].publisher;
    const clause = sentence.replace(/^(The|A|An|After|In|On|At|For|Under|With|As|It|Its|They|This|That) /,
      (word) => word.toLowerCase());
    const text = clause !== sentence
      ? "According to " + publisher + ", " + clause
      : sentence.replace(/\.$/, "") + ", according to " + publisher + ".";
    paragraphs.push({ text, sourceIds: [index + 1] });
  }
  return paragraphs;
}
