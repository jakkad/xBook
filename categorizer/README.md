# Categorizer

Scripts to assign categories and tags to bookmarks stored in the SQLite database.
All scripts read/write directly to `dashboard/prisma/dev.db` — no dashboard server required.

Run all commands from the **project root** (`xBook/`).

---

## Scripts

| Script | Purpose |
|---|---|
| `export.mjs` | Export uncategorized posts to CSV |
| `import.mjs` | Import a categorized CSV back into the database |
| `auto-categorize.mjs` | Auto-categorize using the Claude API |

---

## Workflow A: Manual via Claude Web (no API key)

### Step 1 — Export

```bash
node categorizer/export.mjs         # only uncategorized posts (default)
node categorizer/export.mjs --all   # all posts, including already-categorized
```

Output: `categorizer/data/bookmarks-export.csv`

### Step 2 — Categorize in Claude Web

Upload the CSV to [claude.ai](https://claude.ai) and use this prompt:

```
I have a CSV of bookmarked tweets. Add two columns:

1. "category" — pick exactly one from:
   Technology, AI & Machine Learning, Business & Startups, Science,
   Design & UX, Programming & Dev, Product & SaaS, Finance & Crypto,
   Politics & Society, Health & Wellness, Education,
   Entertainment & Culture, Marketing & Growth, Career & Productivity, Other

2. "tags" — 1 to 4 specific tags, lowercase and hyphenated, separated by semicolons.
   Examples: javascript;react;open-source  or  llm;fine-tuning  or  vc-funding;saas

Return the full CSV with all original columns preserved plus the two new columns.
```

Save the result as `categorizer/data/bookmarks-categorized.csv`.

### Step 3 — Import

```bash
node categorizer/import.mjs
# or point to a custom file:
node categorizer/import.mjs path/to/custom.csv
```

The import is **idempotent** — safe to run multiple times. Duplicate entries are ignored.

---

## Workflow B: Automatic via Claude API

Requires an Anthropic API key.

```bash
ANTHROPIC_API_KEY=sk-... node categorizer/auto-categorize.mjs
```

The script:
- Reads all uncategorized posts from SQLite
- Sends them to Claude in batches of 30
- Writes categories and tags back to the database

---

## Categories

| Name | Color |
|---|---|
| Technology | `#3b82f6` |
| AI & Machine Learning | `#8b5cf6` |
| Business & Startups | `#f59e0b` |
| Science | `#10b981` |
| Design & UX | `#ec4899` |
| Programming & Dev | `#06b6d4` |
| Product & SaaS | `#f97316` |
| Finance & Crypto | `#22c55e` |
| Politics & Society | `#ef4444` |
| Health & Wellness | `#84cc16` |
| Education | `#0ea5e9` |
| Entertainment & Culture | `#e879f9` |
| Marketing & Growth | `#fb923c` |
| Career & Productivity | `#a3e635` |
| Other | `#71717a` |

---

## Data folder

`categorizer/data/` is gitignored. CSV files land here and stay local.
