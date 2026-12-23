"""One private SQLite library per Android installation, no network listener.

Trove AI Android adaptation, Dec 2026. Every request opens a short transaction.
Fetching pages or invoking a model always happens outside the DB transaction.
"""

import json
import re
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from app.services import graph_service as graph
from app.services.language import highlights
from app.services.parser_service import canonical, parser_service, safe_url

MEDIA = re.compile(r"[0-9a-f]{64}\.jpg\Z")
JSON_FIELDS = ("key_points", "manual_tags", "auto_tags", "hidden_tags", "images")
STATUSES = ("unread", "reading", "completed", "archived")
SCHEMA = """
CREATE TABLE IF NOT EXISTS articles (
 id TEXT PRIMARY KEY, dedup_key TEXT UNIQUE, url TEXT NOT NULL DEFAULT '',
 title TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', content_type TEXT NOT NULL,
 source_platform TEXT NOT NULL, clean_content TEXT NOT NULL DEFAULT '',
 reflection TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
 key_points TEXT NOT NULL DEFAULT '[]', manual_tags TEXT NOT NULL DEFAULT '[]',
 auto_tags TEXT NOT NULL DEFAULT '[]', hidden_tags TEXT NOT NULL DEFAULT '[]', images TEXT NOT NULL DEFAULT '[]',
 status TEXT NOT NULL DEFAULT 'unread', previous_status TEXT NOT NULL DEFAULT 'unread',
 is_favorited INTEGER NOT NULL DEFAULT 0,
 fetch_status TEXT NOT NULL DEFAULT 'completed', fetch_error TEXT NOT NULL DEFAULT '',
 ai_status TEXT NOT NULL DEFAULT 'none', ai_error TEXT NOT NULL DEFAULT '',
 vision INTEGER NOT NULL DEFAULT 0, custom_title INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS articles_time ON articles(created_at DESC);
CREATE TABLE IF NOT EXISTS aliases (
 dedup_key TEXT PRIMARY KEY, article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS knowledge_edges (
 id TEXT PRIMARY KEY,
 source TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
 target TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
 relation_type TEXT NOT NULL, relation_desc TEXT NOT NULL, weight REAL NOT NULL,
 origin TEXT NOT NULL, CHECK(source <> target)
);
CREATE INDEX IF NOT EXISTS edge_source ON knowledge_edges(source);
CREATE INDEX IF NOT EXISTS edge_target ON knowledge_edges(target);
CREATE TABLE IF NOT EXISTS reviews (
 period INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL, generated_at TEXT NOT NULL
);
"""


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def dumps(v):
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def clean(text, limit=600):
    if not isinstance(text, str):
        return ""
    # Delete NUL and isolated surrogates before binding strings with sqlite3.
    return text.replace("\x00", "").encode("utf-8", "replace").decode("utf-8").strip()[:limit]


def one_line(text, limit=260):
    return re.sub(r"\s+", " ", clean(text, limit * 3))[:limit]


def clean_images(names, root):
    return list(
        dict.fromkeys(
            x
            for x in (names or [])
            if isinstance(x, str) and MEDIA.fullmatch(x) and (Path(root) / "media" / x).is_file()
        )
    )[:12]


def create_db(root):
    root = Path(root)
    (root / "media").mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(str(root / "lingganji.sqlite"), timeout=10)
    try:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)
        if "hidden_tags" not in {r[1] for r in db.execute("PRAGMA table_info(articles)")}:
            db.execute("ALTER TABLE articles ADD COLUMN hidden_tags TEXT NOT NULL DEFAULT '[]'")
        db.execute("PRAGMA user_version=2")
        db.commit()
        # Drafts lost to process death can leave photos. Never touch recently
        # created media here because a share intent may already be importing it.
        cutoff = time.time() - 86400
        referenced = {
            name for r in db.execute("SELECT images FROM articles") for name in json.loads(r[0])
        }
        for path in (root / "media").iterdir():
            if path.name in referenced or not (
                MEDIA.fullmatch(path.name) or path.name.endswith(".part")
            ):
                continue
            try:
                if path.stat().st_mtime < cutoff:
                    path.unlink(missing_ok=True)
            except OSError:
                pass
    finally:
        db.close()


@contextmanager
def connect(root, write=False):
    db = sqlite3.connect(str(Path(root) / "lingganji.sqlite"), timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        if write:
            db.execute("BEGIN IMMEDIATE")
        else:
            db.execute("BEGIN")
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _decode(row):
    if row is None:
        raise ValueError("这条收藏已删除")
    a = dict(row)
    for k in JSON_FIELDS:
        if k in a:
            a[k] = json.loads(a[k])
    hidden = {name.casefold() for name in a.get("hidden_tags", [])}
    a["tags"] = graph.normalize_tags(
        a.get("manual_tags", [])
        + [tag for tag in a.get("auto_tags", []) if tag.casefold() not in hidden]
    )
    a["is_favorited"] = bool(a.get("is_favorited"))
    return a


def get_article(db, aid):
    return _decode(db.execute("SELECT * FROM articles WHERE id=?", (aid,)).fetchone())


def catalog(db, excluding=""):
    rows = db.execute(
        """SELECT id,title,author,source_platform,content_type,url,summary,
        substr(clean_content,1,260) as excerpt, length(clean_content) as body_length,
        substr(reflection,1,140) as reflection, manual_tags,auto_tags,hidden_tags,images,status,
        is_favorited, fetch_status,fetch_error,ai_status,ai_error,created_at,updated_at
        FROM articles WHERE id<>? ORDER BY created_at DESC, rowid DESC""",
        (excluding,),
    )
    items = []
    for row in rows:
        a = _decode(row)
        if not a["summary"]:
            a["summary"] = graph.text_only(a["excerpt"])[:130]
        a.pop("excerpt")
        items.append(a)
    return items


def dto(a):
    item = dict(a)
    if "clean_content" in a:
        item["body_length"] = len(a["clean_content"])
        item["word_count"] = parser_service.count_words(graph.text_only(a["clean_content"]))
        item["reading_time"] = parser_service.estimate_reading_time(item["word_count"])
        item["highlights"] = (
            []
            if a["summary"]
            else highlights(graph.text_only(a["clean_content"][:30000]), a["tags"])
        )
        item["suggested_tags"] = list(a["auto_tags"])
    else:
        item.pop("hidden_tags", None)
    item["tags"] = [
        {
            "id": tag,
            "name": tag,
            "is_ai_generated": tag not in a["manual_tags"] and a.get("ai_status") == "done",
        }
        for tag in a["tags"]
    ]
    for key in ("dedup_key", "vision", "custom_title", "revision", "auto_tags"):
        item.pop(key, None)
    return item


def get_edges(db, include_hidden=False):
    sql = "SELECT * FROM knowledge_edges"
    if not include_hidden:
        sql += " WHERE origin <> 'dismissed'"
    return [dict(r) for r in db.execute(sql + " ORDER BY weight DESC,id")]


def edge_id(source, target):
    return ":".join(sorted((source, target)))


def put_edge(db, source, target, kind, description, origin="manual", weight=1.0):
    if source == target or not source or not target or kind not in graph.RELATIONS:
        raise ValueError("请关联另一篇收藏并选择关系")
    eid = edge_id(source, target)
    prior = db.execute("SELECT origin FROM knowledge_edges WHERE id=?", (eid,)).fetchone()
    priority = {"local": 0, "ai": 1, "manual": 2, "dismissed": 2}
    if prior and priority[prior["origin"]] > priority[origin]:
        return
    db.execute(
        "INSERT OR REPLACE INTO knowledge_edges VALUES(?,?,?,?,?,?,?)",
        (
            eid,
            source,
            target,
            kind,
            one_line(description, 280),
            min(1.0, max(0.01, float(weight))),
            origin,
        ),
    )


def reindex(db, article, drop_ai=False):
    kinds = "('local','ai')" if drop_ai else "('local')"
    db.execute(
        f"DELETE FROM knowledge_edges WHERE origin IN {kinds} AND (source=? OR target=?)",
        (article["id"], article["id"]),
    )
    if not article["tags"] and not article["clean_content"]:
        return
    a = dict(article)
    if not a["summary"]:
        a["summary"] = graph.text_only(a["clean_content"][:260])[:130]
    for e in graph.derive_edges(a, catalog(db, a["id"])):
        put_edge(
            db,
            e["source"],
            e["target"],
            e["relation_type"],
            e["relation_desc"],
            "local",
            e["weight"],
        )


def match(db, key):
    if not key:
        return None
    row = db.execute(
        "SELECT id FROM articles WHERE dedup_key=? UNION ALL SELECT article_id FROM aliases WHERE dedup_key=? LIMIT 1",
        (key, key),
    ).fetchone()
    return row[0] if row else None


def create_article(db, data, root, auto_ai=False, rebuild=True):
    url = safe_url(clean(data.get("url"), 9000))
    key = canonical(url)
    existing = match(db, key)
    if existing:
        return {"id": existing, "duplicate": True}
    manual_title = one_line(data.get("title"))
    body = clean(data.get("clean_content"), 240000)
    reflection = clean(data.get("reflection"), 30000)
    images = clean_images(data.get("images"), root)
    if not (url or body or images or manual_title):
        raise ValueError("请先添加链接、正文或图片")
    tags = graph.normalize_tags(data.get("manual_tags"))
    source = (
        parser_service.detect_platform(url)
        if url
        else ("image" if images and (not body or data.get("content_origin") == "image") else "note")
    )
    title = manual_title
    if source == "image" and not title and body:
        lines = (graph.text_only(line) for line in body[:1200].splitlines())
        title = next(
            (
                line[:52]
                for line in lines
                if len(re.findall("[\\u4e00-\\u9fff]", line)) >= 5
                or len(re.findall("[a-zA-Z]{3,}", line)) >= 4
            ),
            "",
        )
    title = title or graph.text_only(body[:250])[:52]
    if not title:
        title = {"wechat": "微信公众号文章", "xhs": "小红书笔记", "image": "图片灵感"}.get(
            source
        ) or (url.split("/")[2] if url else "未命名灵感")
    fetch = bool(url and not body and data.get("fetch", True))
    generated = graph.extract_topics(title, body) if body else []
    aid = uuid4().hex
    created = now()
    db.execute(
        """INSERT INTO articles (id,dedup_key,url,title,custom_title,content_type,
        source_platform,author,clean_content,reflection,manual_tags,auto_tags,images,fetch_status,
        created_at,updated_at,ai_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            aid,
            key,
            url,
            title,
            int(bool(manual_title and not data.get("suggested_title"))),
            "article" if url else "note",
            source,
            one_line(data.get("author"), 90),
            body,
            reflection,
            dumps(tags),
            dumps(generated),
            dumps(images),
            "pending" if fetch else ("partial" if url and not body else "completed"),
            created,
            created,
            "pending" if auto_ai and (body or fetch) else "none",
        ),
    )
    if rebuild:
        reindex(db, get_article(db, aid))
    return {"id": aid, "duplicate": False}


def update_article(db, aid, data, root):
    a = get_article(db, aid)
    fields = {}
    if data.get("status") in STATUSES:
        status = data["status"]
        if status == "archived" and a["status"] != "archived":
            fields["previous_status"] = a["status"]
        fields["status"] = status
    if "is_favorited" in data:
        fields["is_favorited"] = int(bool(data["is_favorited"]))
    if "reflection" in data:
        fields["reflection"] = clean(data["reflection"], 30000)
    if "author" in data:
        fields["author"] = one_line(data["author"], 90)
    if "hidden_tags" in data:
        fields["hidden_tags"] = dumps(graph.normalize_tags(data.get("hidden_tags"), 50))
    if "manual_tags" in data:
        fields["manual_tags"] = dumps(graph.normalize_tags(data["manual_tags"]))
    if "images" in data:
        fields["images"] = dumps(clean_images(data["images"], root))
    if "title" in data:
        title = one_line(data["title"])
        if not title:
            raise ValueError("请填写标题")
        if title != a["title"]:
            fields.update(title=title, custom_title=1)
    if "clean_content" in data:
        body = clean(data["clean_content"], 240000)
        if body != a["clean_content"]:
            fields.update(
                clean_content=body,
                fetch_error="",
                fetch_status="completed" if body or not a["url"] else "partial",
            )
    changed = any(k in fields for k in ("clean_content", "title")) or (
        "images" in fields and json.loads(fields["images"]) != a["images"]
    )
    if changed:
        fields.update(
            revision=a["revision"] + 1,
            summary="",
            key_points="[]",
            ai_status="none",
            ai_error="",
            vision=0,
            auto_tags=dumps(
                graph.extract_topics(
                    fields.get("title", a["title"]), fields.get("clean_content", a["clean_content"])
                )
            ),
        )
    if fields:
        fields["updated_at"] = now()
        db.execute(
            "UPDATE articles SET " + ", ".join(k + "=?" for k in fields) + " WHERE id=?",
            (*fields.values(), aid),
        )
    current = get_article(db, aid)
    if changed or "manual_tags" in fields or "hidden_tags" in fields:
        reindex(db, current, drop_ai=changed)
    return dto(current)


def release_images(db, root, names):
    """Dispose of abandoned drafts without removing a shared photo."""
    for name in set(clean_images(names, root)):
        if db.execute("SELECT 1 FROM articles WHERE instr(images,?)>0 LIMIT 1", (name,)).fetchone():
            continue
        try:
            (Path(root) / "media" / name).unlink(missing_ok=True)
        except OSError:
            pass


def merge_article(db, aid, draft, root):
    """Explicit merge with the *current* stored record, even if a fetch finished while editing."""
    article = get_article(db, aid)
    if match(db, canonical(safe_url(draft.get("url")))) != aid:
        raise ValueError("原收藏已变化，请重新保存")
    changes = {}
    for key, limit in (("reflection", 30000), ("clean_content", 240000)):
        value = clean(draft.get(key), limit)
        if value and value not in article[key]:
            changes[key] = (article[key] + "\n\n" + value).strip()
            if len(changes[key]) > limit:
                raise ValueError("合并后的文字太长，请分开保存")
    tags = graph.normalize_tags(
        article["manual_tags"] + graph.normalize_tags(draft.get("manual_tags")), 24
    )
    images = list(dict.fromkeys(article["images"] + clean_images(draft.get("images"), root)))
    if len(tags) > 12 or len(images) > 12:
        raise ValueError("合并后超过 12 个标签或 12 张图片，请精简后再试")
    if tags != article["manual_tags"]:
        changes["manual_tags"] = tags
    if images != article["images"]:
        changes["images"] = images
    if draft.get("title") and not draft.get("suggested_title"):
        changes["title"] = draft["title"]
    if draft.get("author"):
        changes["author"] = draft["author"]
    return update_article(db, aid, changes, root)


def collapse_empty_redirect(db, article, target):
    """A redirected, untouched link placeholder may be folded into its existing destination.
    Keep any user edits, attached pictures or personally managed links intact.
    """
    aid = article["id"]
    if (
        article["custom_title"]
        or article["reflection"]
        or article["manual_tags"]
        or article["status"] != "unread"
        or article["images"]
        or article["clean_content"]
        or article["is_favorited"]
        or article["author"]
        or db.execute(
            "SELECT 1 FROM knowledge_edges WHERE (source=? OR target=?) AND origin<>'local'",
            (aid, aid),
        ).fetchone()
    ):
        return False
    db.execute("UPDATE aliases SET article_id=? WHERE article_id=?", (target, aid))
    for key in (article["dedup_key"], "id:" + aid):
        db.execute("INSERT OR REPLACE INTO aliases VALUES(?,?)", (key, target))
    db.execute("DELETE FROM articles WHERE id=?", (aid,))
    return True
