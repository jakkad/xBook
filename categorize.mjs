/**
 * Auto-categorize xBook posts using Claude API.
 *
 * Usage:
 *   cd dashboard && ANTHROPIC_API_KEY=sk-... node ../categorize.mjs
 *
 * Reads posts from the dashboard (http://localhost:3000),
 * asks Claude to assign broad Categories + specific Tags,
 * creates missing categories/tags, then applies them via the bulk API.
 */

import Anthropic from "@anthropic-ai/sdk";

const DASHBOARD = "http://localhost:3000";
const BATCH_SIZE = 30; // posts per Claude call
const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env

// ── Helpers ──────────────────────────────────────────────────────────────────

async function apiFetch(path, options = {}) {
  const res = await fetch(`${DASHBOARD}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`${options.method || "GET"} ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

// Fetch all posts (all pages)
async function fetchAllPosts() {
  const all = [];
  let page = 1;
  const limit = 100;
  while (true) {
    const data = await apiFetch(`/api/bookmarks?page=${page}&limit=${limit}`);
    all.push(...data.posts);
    if (all.length >= data.total || data.posts.length === 0) break;
    page++;
  }
  return all;
}

// Get or create a category by name, return its id
async function getOrCreateCategory(name, colorMap) {
  const all = await apiFetch("/api/categories");
  const existing = all.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;
  const color = colorMap[name.toLowerCase()] || "#6366f1";
  const created = await apiFetch("/api/categories", {
    method: "POST",
    body: JSON.stringify({ name, color }),
  });
  return created.id;
}

// Get or create a tag by name, return its id
async function getOrCreateTag(name) {
  const all = await apiFetch("/api/tags");
  const existing = all.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;
  const created = await apiFetch("/api/tags", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return created.id;
}

// Ask Claude to categorize a batch of posts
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

Return ONLY a JSON array — no markdown fences — with exactly ${posts.length} objects in the same order as the input, like:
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
  // Strip markdown fences if present
  const jsonText = text.replace(/^```[a-z]*\n?/i, "").replace(/```$/m, "").trim();
  return JSON.parse(jsonText);
}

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

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log("📚 Fetching all posts from dashboard...");
  const allPosts = await fetchAllPosts();
  console.log(`   Found ${allPosts.length} posts total.\n`);

  if (allPosts.length === 0) {
    console.log("No posts to categorize.");
    return;
  }

  // Filter to posts that don't already have categories assigned
  const uncategorized = allPosts.filter((p) => p.categories.length === 0);
  console.log(`   ${uncategorized.length} posts have no category yet (will skip already-categorized).\n`);

  if (uncategorized.length === 0) {
    console.log("All posts are already categorized!");
    return;
  }

  const totalBatches = Math.ceil(uncategorized.length / BATCH_SIZE);
  let totalCategorized = 0;

  for (let batchNum = 1; batchNum <= totalBatches; batchNum++) {
    const start = (batchNum - 1) * BATCH_SIZE;
    const batch = uncategorized.slice(start, start + BATCH_SIZE);

    console.log(`🔄 Batch ${batchNum}/${totalBatches} — processing ${batch.length} posts...`);

    let results;
    try {
      results = await categorizeBatch(batch);
    } catch (err) {
      console.error(`   ❌ Claude API error: ${err.message}`);
      console.log("   Skipping this batch and continuing...\n");
      continue;
    }

    // Collect all unique categories and tags needed
    const categoryNames = [...new Set(results.map((r) => r.category))];
    const tagNames = [...new Set(results.flatMap((r) => r.tags || []))];

    // Create/get IDs for categories and tags
    const categoryIdMap = {};
    for (const name of categoryNames) {
      try {
        categoryIdMap[name] = await getOrCreateCategory(name, CATEGORY_COLORS);
      } catch (err) {
        console.error(`   ⚠️  Could not create category "${name}": ${err.message}`);
      }
    }

    const tagIdMap = {};
    for (const name of tagNames) {
      try {
        tagIdMap[name] = await getOrCreateTag(name);
      } catch (err) {
        console.error(`   ⚠️  Could not create tag "${name}": ${err.message}`);
      }
    }

    // Apply categories and tags per post
    for (const result of results) {
      const post = batch[result.index - 1];
      if (!post) continue;

      const categoryId = categoryIdMap[result.category];
      const tagIds = (result.tags || []).map((t) => tagIdMap[t]).filter(Boolean);

      try {
        if (categoryId) {
          await apiFetch("/api/bookmarks/bulk", {
            method: "POST",
            body: JSON.stringify({
              ids: [post.id],
              action: "addCategory",
              categoryIds: [categoryId],
            }),
          });
        }
        if (tagIds.length > 0) {
          await apiFetch("/api/bookmarks/bulk", {
            method: "POST",
            body: JSON.stringify({
              ids: [post.id],
              action: "addTag",
              tagIds,
            }),
          });
        }
      } catch (err) {
        console.error(`   ⚠️  Failed to apply labels to post ${post.id}: ${err.message}`);
      }
    }

    totalCategorized += batch.length;

    // Summary for this batch
    const categorySummary = Object.entries(
      results.reduce((acc, r) => {
        acc[r.category] = (acc[r.category] || 0) + 1;
        return acc;
      }, {})
    )
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `${name}: ${count}`)
      .join(", ");

    console.log(`   ✅ Done! ${batch.length} posts categorized.`);
    console.log(`   📊 ${categorySummary}`);
    console.log(`   Progress: ${totalCategorized}/${uncategorized.length} total\n`);

    // Small delay to avoid hitting API rate limits
    if (batchNum < totalBatches) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  console.log(`\n🎉 All done! Categorized ${totalCategorized} posts across ${totalBatches} batches.`);
  console.log("   Refresh your dashboard to see the categories and tags.");
}

main().catch((err) => {
  console.error("\n💥 Fatal error:", err.message);
  process.exit(1);
});
