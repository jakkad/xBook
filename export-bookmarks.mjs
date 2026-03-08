/**
 * Export uncategorized bookmarks to CSV for manual categorization.
 *
 * Usage:
 *   node export-bookmarks.mjs
 *   node export-bookmarks.mjs --all    # include already-categorized posts too
 *
 * Outputs: bookmarks-export.csv
 *
 * CSV columns: id, username, authorName, content
 * Feed this CSV to Claude Web and ask it to add "category" and "tags" columns.
 * Then run: node import-categories.mjs
 */

import { createRequire } from "module";
const require = createRequire(import.meta.url);
const Database = require("./dashboard/node_modules/better-sqlite3");
import { writeFileSync } from "fs";
import { resolve } from "path";

const DB_PATH = resolve("dashboard/prisma/dev.db");
const OUT_PATH = resolve("bookmarks-export.csv");
const MAX_CONTENT_LEN = 500;
const includeAll = process.argv.includes("--all");

const db = new Database(DB_PATH, { readonly: true });

// Posts that have no category assigned (unless --all)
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

// Escape a CSV cell value
function csvCell(val) {
  const str = String(val ?? "").replace(/\r?\n/g, " ").trim();
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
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

console.log(`Exported ${posts.length} posts to ${OUT_PATH}`);
console.log();
console.log("Next steps:");
console.log("  1. Upload bookmarks-export.csv to Claude Web");
console.log('  2. Ask: "Add two columns: category (one of: Technology, AI & Machine Learning,');
console.log("     Business & Startups, Science, Design & UX, Programming & Dev, Product & SaaS,");
console.log("     Finance & Crypto, Politics & Society, Health & Wellness, Education,");
console.log('     Entertainment & Culture, Marketing & Growth, Career & Productivity, Other)');
console.log('     and tags (1-4 lowercase hyphenated tags, semicolon-separated). Return as CSV."');
console.log("  3. Save the result as bookmarks-categorized.csv");
console.log("  4. Run: node import-categories.mjs");
