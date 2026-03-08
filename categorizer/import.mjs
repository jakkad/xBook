/**
 * Import categorized bookmarks from CSV into SQLite.
 *
 * Usage (run from project root):
 *   node categorizer/import.mjs                              # default input file
 *   node categorizer/import.mjs path/to/custom.csv          # custom file
 *
 * Default input: categorizer/data/bookmarks-categorized.csv
 *
 * Expected CSV columns (header row required):
 *   id, category, tags
 *   - id: the post ID from the export
 *   - category: e.g. "Technology"
 *   - tags: semicolon-separated, e.g. "javascript;react;open-source"
 *     (commas also accepted if the field is quoted)
 *
 * The script is idempotent — safe to run multiple times.
 */

import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { readFileSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const Database = require(resolve(__dirname, "../dashboard/node_modules/better-sqlite3"));

const DB_PATH = resolve(__dirname, "../dashboard/prisma/dev.db");
const IN_PATH = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(__dirname, "data/bookmarks-categorized.csv");

// ── CSV parser (handles quoted fields) ────────────────────────────────────────

function parseCSV(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const result = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = [];
    let i = 0;
    while (i < line.length) {
      if (line[i] === '"') {
        let cell = "";
        i++;
        while (i < line.length) {
          if (line[i] === '"' && line[i + 1] === '"') { cell += '"'; i += 2; }
          else if (line[i] === '"') { i++; break; }
          else { cell += line[i++]; }
        }
        cells.push(cell);
        if (line[i] === ",") i++;
      } else {
        const end = line.indexOf(",", i);
        if (end === -1) { cells.push(line.slice(i)); break; }
        cells.push(line.slice(i, end));
        i = end + 1;
      }
    }
    result.push(cells);
  }
  return result;
}

// ── Simple unique ID generator (cuid-like) ────────────────────────────────────

function makeId() {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return `c${ts}${rand}`.slice(0, 25);
}

// ── Main ──────────────────────────────────────────────────────────────────────

const csv = readFileSync(IN_PATH, "utf8");
const [headerRow, ...dataRows] = parseCSV(csv);

const idxId = headerRow.findIndex((h) => h.trim().toLowerCase() === "id");
const idxCat = headerRow.findIndex((h) => h.trim().toLowerCase() === "category");
const idxTags = headerRow.findIndex((h) => h.trim().toLowerCase() === "tags");

if (idxId === -1 || idxCat === -1 || idxTags === -1) {
  console.error(`CSV must have columns: id, category, tags`);
  console.error(`Found: ${headerRow.join(", ")}`);
  process.exit(1);
}

const db = new Database(DB_PATH);

const getCategory = db.prepare("SELECT id FROM Category WHERE lower(name) = lower(?)");
const insertCategory = db.prepare(
  "INSERT OR IGNORE INTO Category (id, name, color, createdAt) VALUES (?, ?, ?, ?)"
);
const getTag = db.prepare("SELECT id FROM Tag WHERE lower(name) = lower(?)");
const insertTag = db.prepare(
  "INSERT OR IGNORE INTO Tag (id, name, createdAt) VALUES (?, ?, ?)"
);
const upsertPostCategory = db.prepare(
  "INSERT OR IGNORE INTO PostCategory (postId, categoryId) VALUES (?, ?)"
);
const upsertPostTag = db.prepare(
  "INSERT OR IGNORE INTO PostTag (postId, tagId) VALUES (?, ?)"
);
const checkPost = db.prepare("SELECT id FROM Post WHERE id = ?");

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

const now = new Date().toISOString();
let applied = 0, skipped = 0;

const applyRow = db.transaction((postId, categoryName, tagNames) => {
  if (!checkPost.get(postId)) { skipped++; return; }

  let cat = getCategory.get(categoryName);
  if (!cat) {
    const color = CATEGORY_COLORS[categoryName.toLowerCase()] ?? "#71717a";
    insertCategory.run(makeId(), categoryName, color, now);
    cat = getCategory.get(categoryName);
  }
  upsertPostCategory.run(postId, cat.id);

  for (const tagName of tagNames) {
    if (!tagName) continue;
    let tag = getTag.get(tagName);
    if (!tag) {
      insertTag.run(makeId(), tagName, now);
      tag = getTag.get(tagName);
    }
    upsertPostTag.run(postId, tag.id);
  }

  applied++;
});

for (const row of dataRows) {
  const postId = row[idxId]?.trim();
  const categoryName = row[idxCat]?.trim();
  const tagsRaw = row[idxTags]?.trim() ?? "";

  if (!postId || !categoryName) continue;

  const tagNames = tagsRaw.split(/[;,]/).map((t) => t.trim().toLowerCase()).filter(Boolean);

  try {
    applyRow(postId, categoryName, tagNames);
  } catch (err) {
    console.error(`  Failed on post ${postId}: ${err.message}`);
  }
}

db.close();

console.log(`Done: ${applied} posts updated, ${skipped} IDs not found.`);
