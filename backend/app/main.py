"""Phone-local replacement for Trove's ASGI entry point. No HTTP server.

Requests come from the packaged React origin via an Android WebMessageListener.
The Android host owns network transport, credential storage and document access.
"""

import json

from app import backup
from app import database as data
from app.services import graph_insights, graph_service, library_jobs, review_service


def initialize(root):
    data.create_db(root)


def step(root, device, local=None):
    return library_jobs.process_next(root, device, local)


def pending(root, device, local):
    return library_jobs.pending(root, device, local)


def browser(root, device, aid, revision=None, url=None, html=None, pictures=None):
    # Native-only entry point. No browser HTML or session is routed through the reader bridge.
    try:
        if revision is None:
            value = library_jobs.browser_target(root, device, aid)
        else:
            value = library_jobs.save_browser(root, device, aid, revision, url, html, pictures)
        return data.dumps({"ok": True, "data": value})
    except ValueError as exc:
        return data.dumps({"ok": False, "error": str(exc)[:180]})


def reset_requests(root):
    # Stop pending/in-flight model updates when endpoint credentials change.
    with data.connect(root, True) as db:
        db.execute("""UPDATE articles SET revision=revision+1, ai_status=CASE WHEN summary='' THEN 'none' ELSE 'done' END,
              ai_error='',vision=0 WHERE ai_status='pending'""")


def _review(root, device, days, use_ai):
    model_revision = device.modelRevision() if use_ai else None
    with data.connect(root) as db:
        report = review_service.snapshot(
            data.catalog(db), data.get_edges(db), days, int(device.offsetMinutes())
        )
        report["saved"] = review_service.read_cached(db, report)
    if use_ai:
        if device.isOffline():
            raise ValueError("请先关闭离线模式")
        result = review_service.generate_review_text(device, report, model_revision)
        with data.connect(root, True) as db:
            fresh = review_service.snapshot(
                data.catalog(db), data.get_edges(db), days, int(device.offsetMinutes())
            )
            if fresh["fingerprint"] != report["fingerprint"]:
                raise ValueError("整理期间收藏有更新，请重新生成")
            db.execute(
                "INSERT OR REPLACE INTO reviews VALUES(?,?,?,?)",
                (days, report["fingerprint"], data.dumps(result), data.now()),
            )
        report["saved"] = result
    report.pop("fingerprint")
    report.pop("sample")
    return report


def _search(db, query):
    q = data.one_line(query, 200).lower()
    # SQLite LIKE with an escaped pattern, including literals %, _, and backslash.
    p = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    cols = [
        "title",
        "author",
        "clean_content",
        "summary",
        "reflection",
        "url",
        "manual_tags",
        "auto_tags",
        "key_points",
    ]
    expr = " OR ".join("lower(" + col + ") LIKE ? ESCAPE '\\'" for col in cols)
    return [r[0] for r in db.execute("SELECT id FROM articles WHERE " + expr, [p] * len(cols))]


def _route(root, device, op, args):
    aid = args.get("id", "")
    if op == "review":
        return _review(root, device, int(args.get("days", 7)), bool(args.get("ai")))
    if op in ("snapshot", "article", "search", "insights"):
        with data.connect(root) as db:
            if op == "article":
                return data.dto(data.get_article(db, aid))
            if op == "search":
                return _search(db, args.get("query", ""))
            rows = data.catalog(db)
            edges = data.get_edges(db)
            redirects = {
                r[0][3:]: r[1]
                for r in db.execute("SELECT * FROM aliases WHERE dedup_key LIKE 'id:%'")
            }
        if op == "insights":
            graph = graph_service.graph_rows(rows, edges)
            return graph_insights.compute_insights(graph["nodes"], graph["edges"])
        return {"items": [data.dto(a) for a in rows], "edges": edges, "redirects": redirects}
    with data.connect(root, True) as db:
        if op == "save":
            return data.create_article(
                db, args, root, device.isConfigured() and device.autoAi() and not device.isOffline()
            )
        if op == "merge":
            return data.merge_article(db, aid, args["data"], root)
        if op == "releaseImages":
            data.release_images(db, root, args.get("images", []))
            return True
        if op == "update":
            return data.update_article(db, aid, args["data"], root)
        if op == "job":
            library_jobs.queue(db, aid, args["action"], device, args.get("vision", False))
            return True
        if op == "delete":
            a = data.get_article(db, aid)
            db.execute("DELETE FROM articles WHERE id=?", (aid,))
            db.execute("DELETE FROM reviews")
            db.commit()
            data.release_images(db, root, a["images"])
            return True
        if op in ("link", "unlink"):
            source = args["source"]
            target = args["target"]
            data.get_article(db, source)
            data.get_article(db, target)
            data.put_edge(
                db,
                source,
                target,
                args.get("relation_type", "related"),
                args.get("relation_desc", ""),
                "manual" if op == "link" else "dismissed",
            )
            return True
    raise ValueError("无法识别此操作")


def call(root, device, op, payload):
    try:
        value = _route(root, device, op, json.loads(payload))
        return data.dumps({"ok": True, "data": value})
    except ValueError as exc:
        return data.dumps({"ok": False, "error": str(exc)[:200] or "请检查输入内容"})


def document(root, kind, filename):
    try:
        value = (
            backup.export_bundle(root, filename)
            if kind == "export"
            else backup.import_bundle(root, filename)
        )
        return data.dumps({"ok": True, "data": value})
    except ValueError as exc:
        return data.dumps({"ok": False, "error": str(exc)})
