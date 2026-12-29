"""Native browser saves use a separate, foreground-only route and the local database."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from app import backup, database, main

PIN = "https://www.zhihu.com/pin/12345"
SAVED = PIN + "?scene=share&share_code=fixture"
DOCUMENT = """<title>观察笔记</title><meta name="author" content="示例作者">
<article><p>用 **星标** 记下想法，下一次离线时也能找到。</p>
<p>行内<span data-formula="a_1"></span>和 <a href="/more">资料</a>。</p>
<img src="https://capture.invalid/0" data-gallery><img src="https://capture.invalid/1" data-gallery>
</article>"""


class BrowserTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = directory.name
        main.initialize(self.root)
        self.device = Mock()
        self.device.isOffline.return_value = False
        self.device.isConfigured.return_value = True
        self.device.autoAi.return_value = True
        self.device.page.return_value = {"error": "原站未开放正文（HTTP 403）"}
        self.pictures = Mock()
        self.pictures.active.return_value = True
        self.pictures.image.side_effect = self.image

    def image(self, slot, referer):
        self.assertEqual(referer, PIN)
        raw = b"\xff\xd8\xfffixture" + slot[-1].encode()
        name = hashlib.sha256(raw).hexdigest() + ".jpg"
        (Path(self.root) / "media" / name).write_bytes(raw)
        return name

    def call(self, op, **kw):
        result = json.loads(main.call(self.root, self.device, op, database.dumps(kw)))
        self.assertTrue(result["ok"], result)
        return result["data"]

    def save(self, **kw):
        self.id = self.call("save", url=SAVED, **kw)["id"]
        if kw.get("fetch", True):
            self.assertTrue(main.step(self.root, self.device))
            self.assertEqual(self.article()["fetch_status"], "failed")
        response = self.browser()
        self.assertTrue(response["ok"], response)
        target = response["data"]
        self.assertEqual(target["url"], SAVED)
        self.revision = target["revision"]

    def article(self):
        return self.call("article", id=self.id)

    def browser(self, *args):
        return json.loads(main.browser(self.root, self.device, self.id, *args))

    def capture(self, html=DOCUMENT):
        return self.browser(self.revision, PIN, html, self.pictures)

    def test_403_then_save_in_place_and_reopen_offline(self):
        self.save(manual_tags=["思考"], reflection="我自己的想法")
        self.call("update", id=self.id, data={"is_favorited": True, "status": "completed"})
        result = self.capture()
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["data"]["images"], 2)
        self.assertEqual(result["data"]["missed"], 0)
        self.assertEqual(self.device.page.call_count, 1)
        self.device.chat.assert_not_called()
        self.device.image.assert_not_called()
        self.assertFalse(main.step(self.root, self.device))
        self.device.isOffline.return_value = True
        main.initialize(self.root)
        a = self.article()
        self.assertEqual(len(self.call("snapshot")["items"]), 1)
        self.assertEqual(a["title"], "观察笔记")
        self.assertEqual(a["author"], "示例作者")
        self.assertEqual(a["url"], SAVED)
        self.assertEqual(a["source_platform"], "zhihu")
        self.assertIn("$$a_1$$", a["clean_content"])
        self.assertIn("https://www.zhihu.com/more", a["clean_content"])
        self.assertNotIn("capture.invalid", a["clean_content"])
        self.assertNotIn("![配图]", a["clean_content"])
        self.assertEqual(len(a["images"]), 2)
        self.assertTrue(a["is_favorited"])
        self.assertEqual(a["status"], "completed")
        self.assertEqual(a["reflection"], "我自己的想法")
        self.assertEqual(a["manual_tags"], ["思考"])
        self.assertEqual(a["fetch_status"], "completed")
        self.assertEqual(a["fetch_error"], "")
        self.assertEqual(a["ai_status"], "none")
        self.assertEqual(self.call("search", query="下一次离线"), [self.id])
        with database.connect(self.root) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM aliases").fetchone()[0], 0)
        path = Path(self.root) / "browser.zip"
        self.assertEqual(backup.export_bundle(self.root, path)["images"], 2)
        with tempfile.TemporaryDirectory() as output:
            main.initialize(output)
            backup.import_bundle(output, path)
            with database.connect(output) as db:
                restored = database.get_article(db, self.id)
                self.assertEqual(restored["clean_content"], a["clean_content"])
                self.assertEqual(restored["images"], a["images"])

    def test_dedup_and_manual_fields(self):
        photo = self.image("2", PIN)
        self.save(title="我选的标题", images=[photo], fetch=False)
        self.assertTrue(self.capture()["ok"])
        self.assertFalse(self.capture()["ok"])  # stale double tap
        self.revision = self.browser()["data"]["revision"]
        self.assertTrue(self.capture()["ok"])
        self.assertEqual(self.article()["title"], "我选的标题")
        self.assertEqual(
            self.article()["images"], [photo, self.image("0", PIN), self.image("1", PIN)]
        )

    def test_verification_blank_or_oversize_never_replace_content(self):
        self.save(fetch=False)
        self.call("update", id=self.id, data={"clean_content": "手动补充"})
        self.revision = self.browser()["data"]["revision"]
        before = self.article()
        for html in (
            "<title>仅有标题</title>",
            "<article>请先登录</article>",
            "<article>安全验证</article>",
            "<article>" + '<img src="https://capture.invalid/0">' * 40 + "安全验证</article>",
            '<article>入口<form><input value="secret"></form></article>',
            "<article>脚本<script>unsafe()</script></article>",
            "<article>403 Forbidden</article>",
            "<article><img src='https://capture.invalid/0'></article>",
            "<article>" + "字" * 240001 + "</article>",
        ):
            with self.subTest(html=html[:40]):
                self.assertFalse(self.capture(html)["ok"])
                self.assertEqual(self.article(), before)
        self.pictures.image.assert_not_called()

    def test_cancel_offline_and_explicit_edits_while_downloading(self):
        self.save(fetch=False)
        before = self.article()
        self.pictures.active.return_value = False
        self.assertFalse(self.capture()["ok"])
        self.pictures.active.return_value = True
        self.device.isOffline.return_value = True
        self.assertFalse(self.browser()["ok"])
        self.assertFalse(self.capture()["ok"])
        self.device.isOffline.return_value = False

        def interrupt(*_):
            self.device.isOffline.return_value = True
            return ""

        self.pictures.image.side_effect = interrupt
        self.assertFalse(self.capture()["ok"])
        self.assertEqual(self.article(), before)
        self.device.isOffline.return_value = False

        def edit(*_):
            self.call("update", id=self.id, data={"clean_content": "新改的版本"})
            return ""

        self.pictures.image.side_effect = edit
        self.assertFalse(self.capture()["ok"])
        self.assertEqual(self.article()["clean_content"], "新改的版本")
        self.assertFalse(self.capture()["ok"])
        self.call("delete", id=self.id)
        self.assertFalse(self.capture()["ok"])

    def test_image_failure_reported_without_losing_text(self):
        self.save()
        self.pictures.image.side_effect = ["", self.image("1", PIN)]
        result = self.capture()
        self.assertEqual(result["data"]["missed"], 1)
        self.assertEqual(result["data"]["images"], 1)
        self.assertEqual(len(self.article()["images"]), 1)
        self.assertIn("下一次离线", self.article()["clean_content"])

    def test_assisted_inline_images_reappear_in_place_independent_of_the_carousel(self):
        self.save(fetch=False)
        html = """<article><p>开头</p><figure><img src="https://capture.invalid/0"></figure>
        <p>中间<img src="https://capture.invalid/1">后面<img src="https://capture.invalid/2"></p>
        <p>结尾<img src="https://capture.invalid/0"></p>
        <img src="https://capture.invalid/3" data-gallery></article>"""
        first, third, gallery = (self.image(str(i), PIN) for i in (0, 2, 3))
        self.pictures.image.side_effect = [first, "", third, gallery]
        result = self.capture(html)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["data"]["missed"], 1)
        self.assertEqual(self.pictures.image.call_count, 4)
        self.device.isOffline.return_value = True
        main.initialize(self.root)
        article = self.article()
        self.assertEqual(article["images"], [first, third, gallery])
        self.assertEqual(
            article["clean_content"],
            f"开头\n\n![配图](media/{first})\n\n中间〔配图未保存〕后面![配图](media/{third})"
            f"\n\n结尾![配图](media/{first})",
        )

    def test_partial_refresh_and_oversize_expansion_preserve_positioned_images(self):
        self.save(fetch=False)
        html = DOCUMENT.replace(" data-gallery", "")
        self.assertTrue(self.capture(html)["ok"])
        self.revision = self.browser()["data"]["revision"]
        before = self.article()
        self.pictures.image.side_effect = ["", self.image("1", PIN)]
        self.assertFalse(self.capture(html)["ok"])
        self.assertEqual(self.article(), before)
        self.pictures.image.side_effect = self.image
        long = "<article>" + "字" * 239960 + '<img src="https://capture.invalid/0"></article>'
        self.assertFalse(self.capture(long)["ok"])
        self.assertEqual(self.article(), before)

    def test_background_work_and_bridge_cannot_start_a_browser_import(self):
        self.id = self.call("save", url=SAVED)["id"]
        self.assertFalse(self.browser()["ok"])
        self.assertFalse(json.loads(main.call(self.root, self.device, "browser", "{}"))["ok"])
        self.assertEqual(self.article()["fetch_status"], "pending")

    def test_rendered_xhs_and_last_formula_image_share_twelve_slots(self):
        self.id = self.call("save", url="https://www.xiaohongshu.com/explore/fixture", fetch=False)[
            "id"
        ]
        self.revision = self.browser()["data"]["revision"]
        html = (
            "<article>已经展开的笔记"
            + "".join(f'<img src="https://capture.invalid/{i}">' for i in range(11))
            + '<img class="inline-equation" src="https://capture.invalid/11"></article>'
        )

        def store(slot, _):
            name = format(int(slot.split("/")[-1]), "064x") + ".jpg"
            (Path(self.root) / "media" / name).write_bytes(b"\xff\xd8\xfffixture")
            return name

        self.pictures.image.side_effect = store
        result = self.browser(
            self.revision, "https://www.xiaohongshu.com/explore/fixture", html, self.pictures
        )
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["data"]["images"], 12)
        self.assertIn("media/" + self.article()["images"][11], self.article()["clean_content"])
