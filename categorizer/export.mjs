/**
 * Export bookmarks from SQLite to CSV for manual categorization.
 *
 * Usage (run from project root):
 *   node categorizer/export.mjs           # only uncategorized posts
 *   node categorizer/export.mjs --all     # all posts
 *
 * Output: categorizer/data/bookmarks-export.csv
 * Then feed that CSV to Claude Web and run: node categorizer/import.mjs
 */

import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { writeFileSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const Database = require(resolve(__dirname, "../dashboard/node_modules/better-sqlite3"));

const DB_PATH = resolve(__dirname, "../dashboard/prisma/dev.db");
const OUT_PATH = resolve(__dirname, "data/bookmarks-export.csv");
const MAX_CONTENT_LEN = 500;
const includeAll = process.argv.includes("--all");

const db = new Database(DB_PATH, { readonly: true });

const query = includeAll
  ? `SELECT p.id, p.username, p.authorName, p.content FROM Post p ORDER BY p.createdAt DESC`
  : `SELECT p.id, p.username, p.authorName, p.content
     FROM Post p
     WHERE NOT EXISTS (SELECT 1 FROM PostCategory pc WHERE pc.postId = p.id)
     ORDER BY p.createdAt DESC`;

const posts = db.prepare(query).all();
db.close();

if (posts.length === 0) {
  console.log("No uncategorized posts found. Use --all to export everything.");
  process.exit(0);
}

function csvCell(val) {
  const str = String(val ?? "").replace(/\r?\n/g, " ").trim();
  if (str.includes(",") || str.includes('"')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const header = "id,username,authorName,content";
const rows = posts.map((p) => {
  const content = p.content.slice(0, MAX_CONTENT_LEN) + (p.content.length > MAX_CONTENT_LEN ? "…" : "");
  return [p.id, p.username, p.authorName, content].map(csvCell).join(",");
});

writeFileSync(OUT_PATH, [header, ...rows].join("\n"), "utf8");

console.log(`Exported ${posts.length} posts → categorizer/data/bookmarks-export.csv`);
console.log();
console.log("Next steps:");
console.log("  1. Upload the CSV to Claude Web");
console.log('  2. Ask it to add "category" and "tags" columns (see categorizer/README.md for the prompt)');
console.log("  3. Save the result as categorizer/data/bookmarks-categorized.csv");
console.log("  4. Run: node categorizer/import.mjs");
