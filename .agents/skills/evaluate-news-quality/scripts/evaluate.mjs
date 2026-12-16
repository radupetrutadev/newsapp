// Run from the Pulse repository root. Keep the fixture and algorithm in the app.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const projectFile = (name) => pathToFileURL(resolve(name));
const mode = process.argv[2];

if (process.argv.length !== 3 || !["clusters", "search", "semantic"].includes(mode)) {
  console.error("Choose one mode: clusters, search or semantic.");
  process.exitCode = 2;
} else if (mode === "clusters") {
  await clusters();
} else {
  // search-eval automatically enables paid embeddings when it sees a key.
  if (mode === "search") {
    delete process.env.OPENAI_API_KEY;
  } else if (!process.env.OPENAI_API_KEY?.trim()) {
    console.error("Semantic search requires OPENAI_API_KEY. Use search for full-text only.");
    process.exit(1);
  }
  // Run the same entry point as npm run search:eval, including its TLS setup.
  await import(projectFile("scripts/search-eval.mjs"));
}

async function clusters() {
  const moduleUrl = projectFile("src/lib/ingest/cluster.ts");
  const { assignClusters, CLUSTER_THRESHOLD } = await import(moduleUrl);
  const { labeledStories } = await import(projectFile("src/lib/ingest/__fixtures__/clusters.ts"));
  const { NOW } = await import(projectFile("src/lib/ingest/test-helpers.ts"));
  const stories = labeledStories.map((item, index) => ({
    ...item,
    id: `story-${index}`,
    tags: item.tags ?? [],
    publishedAt: new Date(NOW.getTime() - item.hoursAgo * 3_600_000).toISOString(),
    clusterId: null,
  }));
  const counts = new Map();
  for (const { event } of stories) counts.set(event, (counts.get(event) ?? 0) + 1);
  const events = [...counts.values()].filter((count) => count > 1).length;
  if (!events) throw new Error("No related pairs in the clustering fixture.");

  console.log(`## Clustering across ${stories.length} stories, ${events} multi-story events and ${counts.size - events} singletons\n`);
  printHeader();
  const current = score(stories, assignClusters(stories));
  printRow(`${CLUSTER_THRESHOLD} (current)`, current);
  for (const [label, pairs] of [["Wrong merge", current.wrong], ["Missed match", current.missed]]) {
    for (const pair of pairs) console.log(`\n${label} — ${pair}`);
  }

  // cluster.ts has no runtime imports. Vary only its numeric constant in memory
  // so the experiment never edits the working tree or changes production code.
  const source = readFileSync(moduleUrl, "utf8");
  const declaration = /^export const CLUSTER_THRESHOLD\s*=\s*([\d.]+);/m;
  if (Number(source.match(declaration)?.[1]) !== CLUSTER_THRESHOLD) {
    throw new Error("Cluster threshold declaration changed. Current metrics are valid, sweep unavailable.");
  }
  console.log("\n### Alternative thresholds\n");
  printHeader();
  for (const threshold of [0.2, 0.225, 0.25, 0.275, 0.3, 0.325, 0.35]) {
    if (threshold === CLUSTER_THRESHOLD) continue;
    const variant = source.replace(declaration, `export const CLUSTER_THRESHOLD = ${threshold};`);
    const js = stripTypeScriptTypes(variant);
    const trial = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
    printRow(threshold, score(stories, trial.assignClusters(stories)));
  }
}

function score(stories, assignments) {
  const group = new Map();
  assignments.forEach(({ articleIds }, index) => {
    for (const id of articleIds) group.set(id, index);
  });
  let correct = 0;
  const wrong = [];
  const missed = [];
  for (const [i, a] of stories.entries()) {
    for (const b of stories.slice(i + 1)) {
      const related = a.event === b.event;
      const joined = group.has(a.id) && group.get(a.id) === group.get(b.id);
      if (joined && related) correct++;
      if (joined !== related) {
        (joined ? wrong : missed).push(`[${a.event}] ${a.title} / [${b.event}] ${b.title}`);
      }
    }
  }
  return { correct, wrong, missed };
}

function printHeader() {
  console.log("| Threshold | Precision | Recall | Correct pairs | Wrong pairs | Missed pairs |");
  console.log("|---|---|---|---|---|---|");
}

function printRow(label, { correct, wrong, missed }) {
  const percent = (total) => total ? `${(100 * correct / total).toFixed(2)}%` : "n/a";
  console.log(`| ${label} | ${percent(correct + wrong.length)} | ${percent(correct + missed.length)} | ${correct} | ${wrong.length} | ${missed.length} |`);
}
