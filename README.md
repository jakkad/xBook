# xBook

xBook brings your X bookmarks into a searchable library in your browser. Browse them in a grid or list, organize them with categories and tags, and export a backup you can keep or move to another device.

The library lives in your browser profile. The extension runs directly from the source files and requires no local server or build step.

## Install from GitHub

1. Clone this repository or download and unzip it using **Code → Download ZIP**.
2. Open Chrome 120 or later and go to `chrome://extensions`.
3. Turn on **Developer mode**, click **Load unpacked**, and select the [`extension/`](extension/) folder inside the project.
4. Sign in to X in the same browser profile. Open xBook from Chrome’s Extensions menu, choose **Open library**, and click **Sync now**.

To update an unpacked installation, replace or update the source files in the same folder and click **Reload** on xBook in `chrome://extensions`.

## Use your library

- **Find bookmarks.** Search post text, authors, categories, and tags. Filter by label or media, switch between grid and list views, or sort by save date or post date.
- **Organize bookmarks.** Create categories and tags in the sidebar. Use **Labels** to edit one bookmark, or **Select** to label several at once.
- **Hide bookmarks.** Hide a bookmark in xBook to leave it out of future syncs. To remove it from your X bookmarks, use X’s bookmark control.
- **Back up your library.** Open **Backups → Download backup** to save a JSON copy. Use **Restore backup** to move it to another profile or device. Restoring replaces the current xBook library, so export it first if you want to keep a copy. Download a backup before uninstalling or switching to an installation with a different extension ID.

### How sync works

xBook reads the main bookmark timeline using your existing X session. Each library is linked to one X account. Only complete scans update the library. An empty result or a large drop can require a second scan before xBook removes missing bookmarks.

After your first successful sync, xBook checks periodically while the browser is running and signed in to X. Turn this off in the toolbar popup under **Settings**. The popup’s **Count only** action checks how many bookmarks X returns without updating the library.

## Auto-Organize with AI

Open **Auto-Organize** in the library sidebar. Choose **Uncategorized bookmarks** or **All bookmarks**. Both workflows show suggested categories and tags for review before you apply them. Applying suggestions keeps your existing labels.

### Connect an API key

1. Choose **OpenAI**, **Claude (Anthropic)**, or **Gemini / Google AI**.
2. Enter your own API key and click **Save connection**.
3. Click **Generate suggestions** and allow xBook to connect to the selected provider when the browser asks.
4. Review the suggestions and click **Apply suggestions**.

Keys are stored in your local browser profile and excluded from backups. xBook sends the selected provider bookmark text, author handles, and label names when you generate suggestions. Your provider may charge for API usage. You can remove a saved key from the same screen.

### Use an AI chat manually

1. Select **Do it manually**, then click **Copy prompt** and **Export bookmark data**.
2. Paste the prompt into your preferred AI chat and attach the exported JSON.
3. Paste the AI’s JSON reply into xBook or choose it as a file, then click **Review response**.
4. Review the suggestions and apply them. For a large export, ask the AI for separate JSON replies and import each in turn.

## Data and permissions

| Data or permission | How xBook uses it |
| --- | --- |
| Browser storage | Saves bookmarks, image URLs, labels, and AI connections locally. xBook has no hosted library or account service. |
| X website access | Reads bookmark pages in your signed-in browser session. Chrome loads post images from their remote URLs when available. |
| Browser alarms | Schedules bookmark checks when automatic sync is enabled. |
| AI provider access | Requested when you generate suggestions with an API key. The manual workflow exports a local file for you to share with a chat of your choice. |

## Migrate from the old SQLite dashboard

If you used the earlier xBook dashboard, keep a copy of its SQLite database. With Python 3, convert it to an extension backup using the [migration script](scripts/export-legacy-library.py).

```sh
python3 scripts/export-legacy-library.py /path/to/dev.db /path/to/xbook-backup.json
```

Open the extension’s **Backups → Restore backup** and select the generated file before your first sync. The converter reads the original database in read-only mode and preserves bookmarks, categories, tags, hidden bookmark IDs, and the linked X account if present.

## Development

The [`extension/`](extension/) directory contains the complete Manifest V3 extension. Load it unpacked to develop and test it. Reload xBook after editing the manifest, service worker, or content scripts, then reopen the library tab.
