# xBook

X (Twitter) bookmark manager. Sync your bookmarks from X, organize them with categories and tags, and browse them in a local dashboard — all without using the X API.

## Modules

| Module | Path | Purpose |
|---|---|---|
| **Dashboard** | `dashboard/` | Next.js web app to browse, search, and manage bookmarks |
| **Extension** | `extension/` | Chrome Extension that scrapes bookmarks from x.com |
| **Categorizer** | `categorizer/` | Scripts to export/import categories via CSV or the Claude API |

---

## 1. Dashboard

Local Next.js app running on `http://localhost:3000`.

**Setup:**
```bash
cd dashboard
npm install
npm run dev
```

**First run — initialize the database:**
```bash
cd dashboard
npx prisma migrate dev --name init
```

Features: search, filter by category/tag, bulk actions, category and tag management.

See [dashboard/README.md](dashboard/README.md) for full details.

---

## 2. Extension

Chrome Extension (Manifest V3) that opens `x.com/i/bookmarks`, auto-scrolls, and sends posts to the dashboard in batches.

**Setup:**
1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select the `extension/` folder
4. Make sure the dashboard is running at `http://localhost:3000`

**Usage:**
1. Click the xBook icon in the toolbar
2. Set the Dashboard URL if needed (default: `http://localhost:3000`)
3. Click **Sync** — the extension will open x.com/i/bookmarks and start scraping

**Settings (popup):**
- `Dashboard URL` — where to POST bookmarks
- `Batch size` — posts per API call (default: 20)
- `Scroll delay` — ms between scrolls (default: 3000) — increase if X flags the account

---

## 3. Categorizer

Scripts for assigning categories and tags to bookmarks. Two workflows:

### A. Manual (Claude Web) — no API key needed

```bash
# 1. Export uncategorized posts
node categorizer/export.mjs

# 2. Upload categorizer/data/bookmarks-export.csv to Claude Web
#    Use the prompt in categorizer/README.md

# 3. Save the result as categorizer/data/bookmarks-categorized.csv

# 4. Import back into the database
node categorizer/import.mjs
```

### B. Automatic (Claude API)

```bash
ANTHROPIC_API_KEY=sk-... node categorizer/auto-categorize.mjs
```

See [categorizer/README.md](categorizer/README.md) for full details.

---

## Project Structure

```
xBook/
├── README.md
├── dashboard/          # Next.js app (App Router, Prisma, SQLite)
│   ├── app/
│   │   ├── api/        # REST API routes
│   │   └── ...         # Pages and components
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── dev.db      # SQLite database
│   └── ...
├── extension/          # Chrome Extension MV3
│   ├── manifest.json
│   ├── content.js      # Scraper (runs on x.com/i/bookmarks)
│   ├── background.js   # Service worker (POSTs to dashboard)
│   ├── popup.html/js   # Sync UI
│   └── icons/
└── categorizer/        # Categorization scripts
    ├── export.mjs      # SQLite → CSV
    ├── import.mjs      # CSV → SQLite
    ├── auto-categorize.mjs  # Claude API auto-categorizer
    ├── README.md
    └── data/           # CSV files (gitignored)
```

---

## Tech Stack

- **Dashboard:** Next.js 16, Tailwind CSS v4, shadcn/ui, Prisma v5, SQLite
- **Extension:** Chrome MV3, vanilla JS
- **Categorizer:** Node.js ESM, better-sqlite3
