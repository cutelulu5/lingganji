"""Durable work. Only phone-local model jobs can run without connectivity."""

import json
import re

from app import database as data
from app.services import ai_service, graph_service
from app.services.parser_service import canonical, parse_document, safe_url


def queue(db, aid, action, device, vision=False):
    a = data.get_article(db, aid)
    if action == "cancel":
        db.execute(
            """UPDATE articles SET revision=revision+1,
            fetch_status=CASE WHEN fetch_status='pending' THEN CASE WHEN clean_content='' THEN 'partial' ELSE 'completed' END ELSE fetch_status END,
            ai_status=CASE WHEN ai_status='pending' THEN CASE WHEN summary='' THEN 'none' ELSE 'done' END ELSE ai_status END,
            vision=0 WHERE id=?""",
            (aid,),
        )
        return
    if device.isOffline():
        raise ValueError("已开启离线模式，可在设置中关闭")
    if action == "fetch" and a["url"]:
        db.execute(
            """UPDATE articles SET fetch_status='pending',fetch_error='',revision=revision+1,
            ai_status=?,ai_error='',vision=0 WHERE id=?""",
            (
                "pending"
                if device.autoAi() and device.isConfigured()
                else ("done" if a["summary"] else "none"),
                aid,
            ),
        )
    elif action == "ai":
        if not device.isConfigured():
            raise ValueError("请先配置模型")
        if not a["clean_content"] and not (a["images"] and vision):
            raise ValueError("没有可分析的正文，请先补充内容")
        if a["fetch_status"] == "pending":
            raise ValueError("文章还在读取中")
        db.execute(
            "UPDATE articles SET ai_status='pending',ai_error='',vision=?,revision=revision+1 WHERE id=?",
            (int(bool(vision)), aid),
        )
    else:
        raise ValueError("无法处理这条收藏")


def _current(db, a, field):
    r = db.execute(
        "SELECT revision,fetch_status,ai_status FROM articles WHERE id=?", (a["id"],)
    ).fetchone()
    return bool(r and r["revision"] == a["revision"] and r[field] == "pending")


def _decode_page(page):
    """Decode the bounded Java byte array via its buffer, without a JVM text copy."""
    raw = page.get("html")
    if isinstance(raw, str):
        return raw
    try:
        return str(raw, str(page.get("charset") or "utf-8"), "replace")
    except LookupError:
        # Some Android charset aliases are not available in embedded Python.
        return str(raw, "utf-8", "replace")


def _fetch(root, device, a):
    page = device.page(a["url"])
    error = page.get("error")
    if error:
        raise ValueError(str(error))
    final_url = safe_url(str(page.get("url")))
    with data.connect(root, True) as db:
        if not _current(db, a, "fetch_status"):
            return
        existing = data.match(db, canonical(final_url))
        if existing and existing != a["id"]:
            if data.collapse_empty_redirect(db, data.get_article(db, a["id"]), existing):
                return
            raise ValueError("短链指向已有收藏，已保留本条的标签和想法。可搜索原文章标题查看。")
    html = _decode_page(page)
    del page
    # Older articles kept only JPEG content hashes, with no record of which
    # pictures the user attached. Never remove an image by position or size.
    legacy = bool(a["images"] and a["revision"] > 1 and "$$" not in a["clean_content"])
    parsed = parse_document(final_url, html, check_legacy_images=legacy)
    del html
    _store_page(root, device, a, final_url, parsed)


def _browser_article(root, device, aid):
    if device.isOffline():
        raise ValueError("请先关闭离线模式")
    with data.connect(root) as db:
        a = data.get_article(db, aid)
    if not a["url"] or "pending" in (a["ai_status"], a["fetch_status"]):
        raise ValueError("这条收藏没有链接或仍在处理中")
    return a


def browser_target(root, device, aid):
    a = _browser_article(root, device, aid)
    return {"url": a["url"], "revision": a["revision"], "hasText": bool(a["clean_content"])}


def save_browser(root, device, aid, revision, url, html, pictures):
    """Called by the native Save button only. Never enqueue a login-dependent page or AI job."""
    if not pictures.active():
        raise ValueError("已停止保存，原收藏未更改")
    a = _browser_article(root, device, aid)
    if a["revision"] != revision:
        raise ValueError("收藏已更新，请返回后重新打开")
    url = safe_url(url)
    if not url.startswith("https://") or len(html) > 1500000:
        raise ValueError("网页无法保存，请尝试复制正文")
    parsed = parse_document(url, html, rendered=True)
    return _store_page(root, device, a, url, parsed, pictures)


def _store_page(root, device, a, final_url, parsed, pictures=None):
    assisted = pictures is not None
    image_source = pictures if assisted else device

    def current_request(db):
        if not assisted:
            return _current(db, a, "fetch_status")
        if device.isOffline() or not pictures.active():
            raise ValueError("已停止保存，原收藏未更改")
        row = db.execute("SELECT revision FROM articles WHERE id=?", (a["id"],)).fetchone()
        if not row or row[0] != a["revision"]:
            raise ValueError("收藏已更新或删除，未写入本次内容")
        return True

    downloaded = {}
    obsolete = set()

    def candidates():
        yield from parsed["images"]
        if not assisted and downloaded:
            # After the other figures have loaded, retry up to two isolated misses
            # once. Don't double a failed batch or extend the browser's time budget.
            missing = [url for url in parsed["images"] if url not in downloaded]
            yield from missing[:2]
        yield from parsed["legacy_formula_images"]

    for url in candidates():
        if device.isOffline() and not assisted:
            return
        with data.connect(root) as db:
            if not current_request(db):
                return
        try:
            filename = str(image_source.image(url, final_url))
            if not data.MEDIA.fullmatch(filename):
                continue
            if url in parsed["legacy_formula_images"]:
                obsolete.add(filename)
            else:
                downloaded[url] = filename
        except Exception:
            continue
    with data.connect(root, True) as db:
        if not current_request(db):
            return
        current = data.get_article(db, a["id"])
        # Keep browser redirects and verification query parameters out of the aliases.
        existing = data.match(db, canonical(final_url)) if not assisted else None
        if existing and existing != a["id"]:
            if data.collapse_empty_redirect(db, current, existing):
                return
            raise ValueError("这条链接指向已有收藏，当前内容已保留")
        # A partial preview must not overwrite previously saved full text.
        if parsed["fetch_status"] == "partial" and current["clean_content"]:
            raise ValueError("本次只取得预览，已保留原有内容")
        if not parsed["content"] and not downloaded and not parsed["title"]:
            raise ValueError("未能读到正文，链接已保存")
        title = current["title"] if current["custom_title"] else parsed["title"] or current["title"]
        retained = [name for name in current["images"] if name not in obsolete]
        incoming = [downloaded[url] for url in parsed["images"] if url in downloaded]
        images = data.clean_images(retained + incoming, root)
        missed = sum(downloaded.get(url) not in images for url in parsed["images"])
        if missed and any(
            f"![配图](media/{name})" in current["clean_content"]
            for name in retained
            if name not in incoming
        ):
            # We cannot infer a missing picture's identity from its ordinal.
            raise ValueError("部分配图读取失败，已保留原有正文和图片位置，可稍后重试")

        def local_image(match):
            # Index the original candidates, not the compacted list of files.
            # A missing download or an existing attachment must not shift later figures.
            slot = int(match[2])
            if slot < len(parsed["images"]):
                name = downloaded.get(parsed["images"][slot])
                if name in images:
                    return f"![{match[1]}](media/{name})"
            return "〔配图未保存〕" if match[1] == "配图" else "〔公式图片未保存〕"

        body = re.sub(
            r"!\[(配图|行内公式|独立公式)\]\(image:(\d{1,2})\)", local_image, parsed["content"]
        )
        if len(body) > 240000:
            # Local references are longer than their temporary slots. Do not
            # truncate a reference or silently discard the article's ending.
            raise ValueError("正文超过 24 万字，请分段复制保存")
        body = data.clean(body, 240000)
        tags = graph_service.extract_topics(title, body, parsed["tags"])
        use_ai = (
            not assisted
            and current["ai_status"] == "pending"
            and bool(body)
            and parsed["fetch_status"] == "completed"
            and device.isConfigured()
        )
        if parsed["source_platform"] == "other" and a["source_platform"] != "other":
            parsed["source_platform"] = a["source_platform"]
        db.execute(
            """UPDATE articles SET title=?,author=?,source_platform=?,clean_content=?,auto_tags=?,
            images=?,fetch_status=?,fetch_error=?,ai_status=?,ai_error='',vision=0,summary='',key_points='[]',
            updated_at=?,revision=revision+1 WHERE id=?""",
            (
                title,
                parsed["author"] or current["author"],
                parsed["source_platform"],
                body,
                data.dumps(tags),
                data.dumps(images),
                parsed["fetch_status"],
                parsed["fetch_error"],
                "pending" if use_ai else "none",
                data.now(),
                a["id"],
            ),
        )
        if not assisted:
            db.execute("INSERT OR IGNORE INTO aliases VALUES(?,?)", (canonical(final_url), a["id"]))
        data.reindex(db, data.get_article(db, a["id"]), drop_ai=True)
        if assisted:
            # Roll back the transaction if the browser closed during local indexing.
            if not pictures.active() or device.isOffline():
                raise ValueError("已停止保存，原收藏未更改")
            saved = {name for name in downloaded.values() if name in images}
            return {"images": len(saved), "missed": missed, "length": len(body)}


def _ai(root, device, a, model_revision):
    with data.connect(root) as db:
        if not _current(db, a, "ai_status"):
            return
        others = data.catalog(db, a["id"])
    parsed = ai_service.parse_article(device, a, others, model_revision)
    with data.connect(root, True) as db:
        if not _current(db, a, "ai_status"):
            return
        body = a["clean_content"]
        if parsed["image_text"] and parsed["image_text"] not in body:
            body = data.clean(body + "\n\n### 图片文字\n\n" + parsed["image_text"], 240000)
        title = a["title"]
        if (
            not a["custom_title"]
            and parsed["title"]
            and (not a["url"] or a["fetch_status"] != "completed")
        ):
            title = parsed["title"]
        tags = parsed["tags"] or a["auto_tags"]
        db.execute(
            """UPDATE articles SET title=?,clean_content=?,summary=?,key_points=?,auto_tags=?,ai_status='done',
             ai_error='',vision=0,updated_at=?,revision=revision+1 WHERE id=?""",
            (
                title,
                body,
                parsed["summary"],
                data.dumps(parsed["key_points"]),
                data.dumps(tags),
                data.now(),
                a["id"],
            ),
        )
        data.reindex(db, data.get_article(db, a["id"]), drop_ai=True)
        for edge in parsed["edges"]:
            other = edge["target"] if edge["target"] != a["id"] else edge["source"]
            if db.execute("SELECT 1 FROM articles WHERE id=?", (other,)).fetchone():
                data.put_edge(
                    db,
                    edge["source"],
                    edge["target"],
                    edge["relation_type"],
                    edge["relation_desc"],
                    "ai",
                    edge["weight"],
                )


def _where(device, local):
    # A link awaiting extraction can also have auto-AI enabled. Do not submit
    # it until the page is available, even if the two workers run concurrently.
    if local is None:
        return "fetch_status='pending' OR ai_status='pending'"
    if device.isLocalModel():
        if local:
            return "ai_status='pending' AND fetch_status<>'pending'"
        return "fetch_status='pending'"
    return "0" if local else "fetch_status='pending' OR ai_status='pending'"


def pending(root, device, local):
    if device.isOffline():
        return False
    with data.connect(root) as db:
        where = _where(device, local)
        return db.execute(f"SELECT 1 FROM articles WHERE {where} LIMIT 1").fetchone() is not None


def process_next(root, device, local=None):
    """One idempotent unit per call. Killing the process leaves 'pending' durable."""
    if device.isOffline():
        return False
    model_revision = device.modelRevision()
    with data.connect(root) as db:
        where = _where(device, local)
        row = db.execute(
            f"SELECT * FROM articles WHERE {where} ORDER BY created_at ASC,rowid ASC LIMIT 1"
        ).fetchone()
        if not row:
            return False
        a = data._decode(row)
    fetch = a["fetch_status"] == "pending"
    try:
        if fetch:
            _fetch(root, device, a)
        else:
            _ai(root, device, a, model_revision)
    except Exception as exc:
        if device.isOffline():
            return False
        msg = "暂时无法读取，链接已保存" if fetch else "整理失败，原收藏已保留"
        if isinstance(exc, ValueError) and not isinstance(exc, json.JSONDecodeError):
            # Native transport supplies localized errors, never request headers.
            s = str(exc)
            if s and any("\u4e00" <= c <= "\u9fff" for c in s):
                msg = data.one_line(s, 160)
        with data.connect(root, True) as db:
            if not _current(db, a, "fetch_status" if fetch else "ai_status"):
                return True
            if fetch:
                db.execute(
                    """UPDATE articles SET fetch_status='failed', fetch_error=?,
                  ai_status=CASE WHEN summary='' THEN 'none' ELSE 'done' END,updated_at=? WHERE id=?""",
                    (msg, data.now(), a["id"]),
                )
            else:
                db.execute(
                    "UPDATE articles SET ai_status='failed',ai_error=?,vision=0,updated_at=? WHERE id=?",
                    (msg, data.now(), a["id"]),
                )
    return True
