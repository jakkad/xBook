/**
 * Auto-categorize bookmarks using the Claude API.
 *
 * Usage (run from project root):
 *   ANTHROPIC_API_KEY=sk-... node categorizer/auto-categorize.mjs
 *
 * Reads posts directly from SQLite, sends batches to Claude,
 * and writes results back to SQLite — no dashboard server needed.
 *
 * Skips posts that already have categories assigned.
 */

import Anthropic from "@anthropic-ai/sdk";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const Database = require(resolve(__dirname, "../dashboard/node_modules/better-sqlite3"));

const DB_PATH = resolve(__dirname, "../dashboard/prisma/dev.db");
const BATCH_SIZE = 30;

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env

// ── Category colors ───────────────────────────────────────────────────────────

const CATEGORY_COLORS = {
  "technology": "#3b82f6",
  "ai & machine learning": "#8b5cf6",
  "business & startups": "#f59e0b",
  "science": "#10b981",
  "design & ux": "#ec4899",
  "programming & dev": "#06b6d4",
  "product & saas": "#f97316",
  "finance & crypto": "#22c55e",
  "politics & society": "#ef4444",
  "health & wellness": "#84cc16",
  "education": "#0ea5e9",
  "entertainment & culture": "#e879f9",
  "marketing & growth": "#fb923c",
  "career & productivity": "#a3e635",
  "other": "#71717a",
};

// ── Simple unique ID generator (cuid-like) ────────────────────────────────────

function makeId() {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return `c${ts}${rand}`.slice(0, 25);
}

// ── Ask Claude to categorize a batch of posts ─────────────────────────────────

async function categorizeBatch(posts) {
  const postsText = posts
    .map(
      (p, i) =>
        `[${i + 1}] @${p.username} (${p.authorName})\n${p.content.slice(0, 400)}${p.content.length > 400 ? "…" : ""}`
    )
    .join("\n\n---\n\n");

  const prompt = `You are a content categorization assistant. Categorize the following ${posts.length} social media posts.

For EACH post assign:
- One broad CATEGORY from: Technology, AI & Machine Learning, Business & Startups, Science, Design & UX, Programming & Dev, Product & SaaS, Finance & Crypto, Politics & Society, Health & Wellness, Education, Entertainment & Culture, Marketing & Growth, Career & Productivity, Other
- 1-4 specific TAGS (lowercase, no spaces — use hyphens). Examples: javascript, react, open-source, llm, vc-funding, product-design, python, saas, crypto, mental-health, career-advice, etc.

Return ONLY a JSON array — no markdown fences — with exactly ${posts.length} objects in the same order as the input:
[
  {"index":1,"category":"Technology","tags":["javascript","open-source"]},
  ...
]

Posts to categorize:

${postsText}`;

  const message = await client.messages.create({
    model: "claude-opus-4-6",
    max_tokens: 4096,
    messages: [{ role: "user", content: prompt }],
  });

  const text = message.content[0].text.trim();
  const jsonText = text.replace(/^```[a-z]*\n?/i, "").replace(/```$/m, "").trim();
  return JSON.parse(jsonText);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const db = new Database(DB_PATH);

  const getCategory = db.prepare("SELECT id FROM Category WHERE lower(name) = lower(?)");
  const insertCategory = db.prepare(
    "INSERT OR IGNORE INTO Category (id, name, color, createdAt) VALUES (?, ?, ?, ?)"
  );
  const getTag = db.prepare("SELECT id FROM Tag WHERE lower(name) = lower(?)");
  const insertTag = db.prepare("INSERT OR IGNORE INTO Tag (id, name, createdAt) VALUES (?, ?, ?)");
  const upsertPostCategory = db.prepare(
    "INSERT OR IGNORE INTO PostCategory (postId, categoryId) VALUES (?, ?)"
  );
  const upsertPostTag = db.prepare(
    "INSERT OR IGNORE INTO PostTag (postId, tagId) VALUES (?, ?)"
  );

  const now = new Date().toISOString();

  function getOrCreateCategory(name) {
    let row = getCategory.get(name);
    if (!row) {
      const color = CATEGORY_COLORS[name.toLowerCase()] ?? "#71717a";
      insertCategory.run(makeId(), name, color, now);
      row = getCategory.get(name);
    }
    return row.id;
  }

  function getOrCreateTag(name) {
    let row = getTag.get(name);
    if (!row) {
      insertTag.run(makeId(), name, now);
      row = getTag.get(name);
    }
    return row.id;
  }

  const uncategorized = db
    .prepare(
      `SELECT id, username, authorName, content FROM Post
       WHERE NOT EXISTS (SELECT 1 FROM PostCategory pc WHERE pc.postId = Post.id)
       ORDER BY createdAt DESC`
    )
    .all();

  console.log(`Found ${uncategorized.length} uncategorized posts.\n`);

  if (uncategorized.length === 0) {
    console.log("Nothing to do.");
    db.close();
    return;
  }

  const totalBatches = Math.ceil(uncategorized.length / BATCH_SIZE);
  let totalDone = 0;

  for (let batchNum = 1; batchNum <= totalBatches; batchNum++) {
    const start = (batchNum - 1) * BATCH_SIZE;
    const batch = uncategorized.slice(start, start + BATCH_SIZE);

    console.log(`Batch ${batchNum}/${totalBatches} — ${batch.length} posts...`);

    let results;
    try {
      results = await categorizeBatch(batch);
    } catch (err) {
      console.error(`  Claude API error: ${err.message} — skipping batch`);
      continue;
    }

    const applyBatch = db.transaction(() => {
      for (const result of results) {
        const post = batch[result.index - 1];
        if (!post) continue;

        const categoryId = getOrCreateCategory(result.category);
        upsertPostCategory.run(post.id, categoryId);

        for (const tagName of result.tags ?? []) {
          const tagId = getOrCreateTag(tagName);
          upsertPostTag.run(post.id, tagId);
        }
      }
    });

    applyBatch();
    totalDone += batch.length;

    const summary = Object.entries(
      results.reduce((acc, r) => { acc[r.category] = (acc[r.category] || 0) + 1; return acc; }, {})
    )
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${name}: ${count}`)
      .join(", ");

    console.log(`  Done. ${summary}`);
    console.log(`  Progress: ${totalDone}/${uncategorized.length}\n`);

    if (batchNum < totalBatches) await new Promise((r) => setTimeout(r, 1000));
  }

  db.close();
  console.log(`All done! ${totalDone} posts categorized.`);
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
