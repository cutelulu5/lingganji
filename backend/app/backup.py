"""Portable Android document format: a UTF-8 manifest and local JPEG files."""

import hashlib
import json
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from app import database as db
from app.services.graph_service import RELATIONS, normalize_tags

FORMAT = "cn.lingganji.library"
LIMIT = 512 * 1024 * 1024
META_LIMIT = 48 * 1024 * 1024


def export_bundle(root, filename):
    with db.connect(root) as c:
        articles = [db._decode(r) for r in c.execute("SELECT * FROM articles ORDER BY created_at")]
        edges = db.get_edges(c, include_hidden=True)
        aliases = [dict(r) for r in c.execute("SELECT * FROM aliases")]
        body = db.dumps(
            {
                "format": FORMAT,
                "version": 1,
                "exported_at": db.now(),
                "articles": articles,
                "edges": edges,
                "aliases": aliases,
            }
        ).encode()
        if len(body) > META_LIMIT:
            raise ValueError("备份文本超过 48 MB")
        images = {name for a in articles for name in db.clean_images(a["images"], root)}
        total = sum((Path(root) / "media" / name).stat().st_size for name in images)
        if total + len(body) > LIMIT:
            raise ValueError("备份超过 512 MB，请先精简图片")
        with zipfile.ZipFile(filename, "w") as z:
            z.writestr("library.json", body, compress_type=zipfile.ZIP_DEFLATED)
            for name in sorted(images):
                z.write(Path(root) / "media" / name, "media/" + name)
    return {"articles": len(articles), "images": len(images)}


def _date(value):
    d = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if d.tzinfo is None:
        raise ValueError
    return d.astimezone(timezone.utc).isoformat(timespec="milliseconds")


def _restore(root, z):
    all_files = z.infolist()
    if len(all_files) > 30001 or sum(i.file_size for i in all_files) > LIMIT:
        raise ValueError
    paths = {i.filename for i in all_files}
    if (
        "library.json" not in paths
        or len(paths) != len(all_files)
        or z.getinfo("library.json").file_size > META_LIMIT
    ):
        raise ValueError
    manifest = json.loads(z.read("library.json"))
    if manifest.get("format") != FORMAT or manifest.get("version") != 1:
        raise ValueError
    articles = manifest["articles"]
    edges = manifest["edges"]
    if (
        not isinstance(articles, list)
        or not isinstance(edges, list)
        or len(articles) > 20000
        or len(edges) > 150000
    ):
        raise ValueError
    media = Path(root) / "media"
    mapping = {}
    added = 0
    with db.connect(root, True) as c:
        for a in articles:
            aid = a["id"]
            if not isinstance(aid, str) or not re.fullmatch("[a-f0-9]{32}", aid) or aid in mapping:
                raise ValueError
            if c.execute("SELECT id FROM articles WHERE id=?", (aid,)).fetchone():
                mapping[aid] = aid
                continue
            for name in a.get("images", [])[:12]:
                if not isinstance(name, str) or not db.MEDIA.fullmatch(name):
                    raise ValueError
                path = "media/" + name
                if path not in paths:
                    continue
                if z.getinfo(path).file_size > 8 * 1024 * 1024:
                    raise ValueError
                raw = z.read(path)
                if (
                    not raw.startswith(b"\xff\xd8\xff")
                    or hashlib.sha256(raw).hexdigest() + ".jpg" != name
                ):
                    raise ValueError
                if not (media / name).exists():
                    (media / name).write_bytes(raw)
            new = db.create_article(
                c,
                {**a, "fetch": False, "content_origin": a.get("source_platform")},
                root,
                rebuild=False,
            )
            if new["duplicate"]:
                mapping[aid] = new["id"]
                continue
            status = a.get("status", "unread")
            if status not in db.STATUSES:
                status = "unread"
            fetch = a.get("fetch_status", "completed")
            if fetch not in ("completed", "failed", "partial"):
                fetch = "partial"
            points = [db.clean(s, 480) for s in a.get("key_points", []) if isinstance(s, str)][:7]
            summary = db.clean(a.get("summary"), 1800)
            c.execute(
                """UPDATE articles SET id=?,created_at=?,is_favorited=?,status=?,previous_status=?,auto_tags=?,hidden_tags=?,
                key_points=?,summary=?,ai_status=?,fetch_status=?,fetch_error=?,custom_title=? WHERE id=?""",
                (
                    aid,
                    _date(a["created_at"]),
                    int(bool(a.get("is_favorited"))),
                    status,
                    a.get("previous_status")
                    if a.get("previous_status") in db.STATUSES[:-1]
                    else "unread",
                    db.dumps(normalize_tags(a.get("auto_tags", []))),
                    db.dumps(normalize_tags(a.get("hidden_tags", []), 50)),
                    db.dumps(points),
                    summary,
                    "done" if summary else "none",
                    fetch,
                    db.one_line(a.get("fetch_error"), 160),
                    int(bool(a.get("custom_title"))),
                    new["id"],
                ),
            )
            mapping[aid] = aid
            added += 1
        for alias in manifest.get("aliases", []):
            aid = mapping.get(alias["article_id"])
            key = alias.get("dedup_key", "")
            if aid and isinstance(key, str) and len(key) <= 9000 and not db.match(c, key):
                c.execute("INSERT INTO aliases VALUES(?,?)", (key, aid))
        for e in edges:
            source = mapping.get(e.get("source"))
            target = mapping.get(e.get("target"))
            if (
                not source
                or not target
                or source == target
                or e.get("relation_type") not in RELATIONS
            ):
                continue
            if c.execute(
                "SELECT id FROM knowledge_edges WHERE id=?", (db.edge_id(source, target),)
            ).fetchone():
                continue
            if e.get("origin") not in ("ai", "local", "manual", "dismissed"):
                continue
            db.put_edge(
                c,
                source,
                target,
                e["relation_type"],
                e.get("relation_desc", ""),
                e["origin"],
                float(e.get("weight", 0.5)),
            )
    return {"added": added, "skipped": len(articles) - added}


def import_bundle(root, filename):
    try:
        with zipfile.ZipFile(filename) as z:
            return _restore(root, z)
    except Exception as exc:
        raise ValueError("备份损坏、过大或不是灵感迹备份，原收藏未更改") from exc
