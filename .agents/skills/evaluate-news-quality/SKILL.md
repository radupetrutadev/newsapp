---
name: evaluate-news-quality
description: Benchmark Pulse (newsapp) story clustering and search relevance. If quality drops, present improvement options and wait for the user to choose before implementing a fix. Use for Full coverage merge errors, search regressions, similarity threshold comparisons, or refreshing measured quality figures. Excludes publisher fact-checking and personalized feed ranking.
---

# Evaluate news quality

Run from the newsapp root with the project's Node version and installed dependencies. Use `npm.cmd` for npm on Windows. Cover both areas by default, or just the requested area. Evaluation alone leaves tracked files unchanged.

## Establish a baseline

Use a supplied report or measure before and after a requested change. Otherwise use comparable published figures in the README's “Full coverage” and “Measuring it” sections, labeled as historical. Check for changes to fixtures, queries, seed stories, migrations and embedding model. When the data or mode differs, explain the difference and report the current measurement separately. Never invent a baseline.

## Full coverage

Run both commands even if the tests find a regression.

```sh
npm test -- src/lib/ingest/cluster.test.ts
node .agents/skills/evaluate-news-quality/scripts/evaluate.mjs clusters
```

The helper runs the actual `assignClusters` on the labeled stories, then tries alternate thresholds in memory. Report pairwise precision, recall, incorrect and missed pairs, plus an example with headlines when available. Two unassigned stories do not form a pair. Use the assertions in `cluster.test.ts` as the acceptance criteria. Flag drops from baseline even if tests pass. Compare candidate recall at perfect precision and favor the current threshold in a tie. Identify any boundary as the highest **tested** cutoff with a wrong merge.

## Search

Run `npm test -- src/lib/search/`. Check Docker availability with `docker info --format '{{.ServerVersion}}'`. The benchmark uses local Supabase with the demo seed, Docker and OpenSSL. On Windows, Git's `usr/bin` can supply OpenSSL. If Docker is unavailable, the seed is missing, or the database lacks the intended migration, report the limitation and finish independent checks. Do not reset the database or apply migrations as part of evaluation.

Run **one** mode. Both use the entry point of `npm run search:eval`, which starts or reuses the local stack.

- Default to `node .agents/skills/evaluate-news-quality/scripts/evaluate.mjs search`. It clears the API key only in the evaluation process.
- Use `node .agents/skills/evaluate-news-quality/scripts/evaluate.mjs semantic` when real embedding evaluation is authorized and `OPENAI_API_KEY` is available. This includes full-text results. It sends local article text and queries to the configured provider, may incur charges and replaces embeddings in the local database. Verify the intended endpoint and demo corpus first. Keep keys private. If unavailable, run full-text alone and label the missing comparison. The E2E stand-in cannot measure real semantic quality.

Report top-3 hits out of all queries, mean reciprocal rank at 10 and the percentage of relevant stories found at 10. Identify queries with changed ranks or persistent misses, distinguishing literal and paraphrased queries. For semantic runs compare the default with the similarity sweep, including unrelated-query results and results per query. Explain any relevance versus false-positive tradeoff.

## Decide whether quality dropped

Finish the requested checks, then show a short table with baseline, current result and delta. Use percentage points for rates. Name the baseline source and separate failed checks from unavailable ones.

- Compare the **current settings** with the same benchmark and search mode. A decrease in precision, recall, top-3 hits, MRR@10 or relevant stories found at 10 counts as a regression. So does an increase in incorrect pairs, missed pairs or unrelated-query hits on the same inputs. Flag mixed results even when other metrics improve or the tests still pass.
- A poor trial threshold, an unchanged miss, a blocked run or a difference between full-text and semantic search does not establish a regression. Treat unavailable or incompatible comparisons as unknown. Report any confirmed drop in the other checks independently.
- If no regression is confirmed, report the outcome and finish any requested benchmark documentation without prompting for a fix. If a drop is confirmed, follow the choice process below before making changes.

## Let the user choose a fix

1. Show what got worse and by how much. Identify affected headlines or queries and inspect the relevant code or recent diff. Distinguish observed failures from suspected causes.
2. Present two or three distinct, numbered improvement ideas grounded in the results. Put the recommended idea first and explain why. For each, name the concrete change and target, expected benefit, main tradeoff and how to verify it. Use measured trial results where available and label untested ideas as hypotheses. If only one fix has evidence, offer a targeted diagnostic experiment as the alternative.
3. For example, when recall falls, compare the best tested cutoff that preserves perfect precision with a change to how the missed stories' terms are weighted. For search, use the affected query type and rank changes to decide whether to investigate lexical matching, rank fusion or the semantic cutoff. Avoid proposing a change to a code path the failing mode never uses.
4. Ask **“Which option should I implement?”** Use a choice tool when available, with short labels matching the numbered ideas and a **Keep current behavior** option. Include the evidence and tradeoffs in the visible prompt or immediately before it. Otherwise end the reply with the choices and question.
5. **Wait for an explicit choice.** Silence, a timeout or a preselected option grants no approval. Leave code, tests, documentation and benchmarks unchanged while waiting. If the user declines, stop. Clarify an ambiguous choice before editing.

## Verify the selected change

Implement only the chosen idea. Keep the original benchmark inputs and acceptance criteria intact. Run the affected tests and repeat the same benchmark in the same mode. Compare the original baseline, regressed run and new result. State whether quality recovered and disclose any remaining losses or blocked checks. If another fix is needed, offer revised options and wait for a new choice.

For clustering changes run `npm test` and keep the README and `src/lib/ingest/cluster.ts` header aligned with verified results. For search weight or `min_similarity` changes the project requires a real keyed evaluation before updating the README. Preserve previous figures if that run is blocked and explain what remains.
