# xBook

X (Twitter) bookmark manager. Sync your bookmarks from X, organize them with categories and tags, and browse them in a local dashboard — all without using the X API.

## Modules

| Module | Path | Purpose |
|---|---|---|
| **Dashboard** | `dashboard/` | Next.js web app to browse, search, and manage bookmarks |
| **Extension** | `extension/` | Chrome extension that syncs bookmarks from X |
| **Categorizer** | `categorizer/` | Scripts to export/import categories via CSV or the Claude API |

---

## 1. Dashboard

Local Next.js app running on `http://localhost:3000`.

Run from the repository root:

```bash
cd dashboard
npm install
# Set DATABASE_URL="file:./dev.db" in .env if it is missing.
npx prisma migrate deploy
npx prisma generate
npm run dev
```

See [dashboard/README.md](dashboard/README.md) for the dashboard API and structure.

---

## 2. Extension

Load the `extension/` folder from `chrome://extensions` with **Developer mode** enabled. If xBook is already installed, click **Reload**. Sign in to X and click **Sync now** in the popup. Use **Count only** to check how many bookmarks X returns without updating the dashboard.

- xBook scans the signed-in account's main bookmark timeline. It adds new posts and removes bookmarks missing from a complete scan. Initial imports into an existing library, empty results, and large drops may require a second complete scan before removing anything.
- After the first successful sync, automatic checks run when Chrome starts, when you reopen the popup after two minutes, every 30 minutes, and shortly after supported bookmark changes on X. Chrome must be running and signed in to X, and the dashboard must be reachable. Turn automatic sync off in **Settings**.
- Deleting from the dashboard hides the bookmark in xBook across future syncs. To remove a bookmark from X, use X's bookmark control. The next successful sync brings that change to the dashboard.
- Each dashboard database links to one X account. X supplies the bookmark pages through the signed-in browser session. xBook keeps request headers in the X tab and sends bookmark data only to the configured local dashboard. Errors or interrupted scans leave the current library in place.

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
│   ├── content.js      # Isolated bridge for the scan tab
│   ├── x-source.js     # Reads the signed-in bookmark timeline
│   ├── background.js   # Schedules scans and updates the dashboard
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
