#!/usr/bin/env python3
"""Convert a legacy xBook SQLite library to an extension backup using read-only access."""

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3


def iso_date(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat()
    date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return date.replace(tzinfo=date.tzinfo or timezone.utc).isoformat()


def read_backup(db):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    categories = [dict(row) for row in db.execute("SELECT id, name, color FROM Category")]
    tags = [dict(row) for row in db.execute("SELECT id, name FROM Tag")]
    post_categories = defaultdict(list)
    post_tags = defaultdict(list)
    for post_id, category_id in db.execute("SELECT postId, categoryId FROM PostCategory"):
        post_categories[post_id].append(category_id)
    for post_id, tag_id in db.execute("SELECT postId, tagId FROM PostTag"):
        post_tags[post_id].append(tag_id)
    hidden = [row[0] for row in db.execute("SELECT tweetId FROM HiddenBookmark")] if "HiddenBookmark" in tables else []
    sync = db.execute("SELECT account FROM BookmarkSync WHERE id = 1").fetchone() if "BookmarkSync" in tables else None
    posts = []
    for row in db.execute("SELECT * FROM Post"):
        post = {key: row[key] for key in ("tweetId", "username", "authorName", "profileImage", "content")}
        post.update(
            mediaUrls=json.loads(row["mediaUrls"]) if "mediaUrls" in row.keys() else [],
            createdAt=iso_date(row["createdAt"]),
            tweetedAt=iso_date(row["tweetedAt"]),
            categoryIds=post_categories[row["id"]],
            tagIds=post_tags[row["id"]],
        )
        posts.append(post)
    return {
        "format": "xbook-library",
        "version": 1,
        "account": sync[0] if sync else None,
        "posts": posts,
        "categories": categories,
        "tags": tags,
        "hidden": hidden,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path, help="Path to the old dev.db file")
    parser.add_argument("output", type=Path, help="Path for the new backup JSON")
    args = parser.parse_args()
    with sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        backup = read_backup(db)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(backup, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(f"Exported {len(backup['posts'])} bookmarks, {len(backup['categories'])} categories, "
          f"and {len(backup['tags'])} tags.")


if __name__ == "__main__":
    main()
