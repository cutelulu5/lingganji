"""Offline regression tests for the same Python entry points embedded in the APK.

Run with Python 3.12 from this checkout and PYTHONPATH=backend.
All webpages, responses, keys and image bytes are synthetic fixtures.
"""

import hashlib
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zipfile import ZipFile

from app import backup, main
from app import database as db
from app.services import graph_service, review_service
from app.services.parser_service import (
    canonical,
    extract_url_from_text,
    parse_document,
    parser_service,
    safe_url,
)

FIXTURES = Path(__file__).parent / "fixtures"
MP = "https://mp.weixin.qq.com/s/fixture0123456789"
XHS = "https://www.xiaohongshu.com/explore/n1"
SHORT = "https://xhslink.com/a/abc"
WECHAT_HTML = (FIXTURES / "wechat.html").read_text(encoding="utf8")
XHS_HTML = (FIXTURES / "xhs.html").read_text(encoding="utf8")
MATH_HTML = r"""<meta property="og:image" content="/inline.png">
<h1 id="activity-name">三角形的面积</h1>
<div id="js_content">
<p>取底边<span class="inline-equation" data-formula="b_1" data-formula-type="inline-equation"><span leaf=""><img data-src="/inline.png"></span></span>，高为<span data-formula="h"><img data-src="/height.png"></span>。</p>
<section class="block-equation" data-formula="\displaystyle A = \frac{b_1 h}{2}"><img data-src="/display.png"></section>
<p>再看下方示意图，比较两种计算方法。</p><img data-src="/figure.jpg">
</div>"""


def mobile_xhs(count=11):
    """Synthetic mobile launcher response. The gallery must not include comments."""
    note = {
        "noteId": "n1",
        "title": "沿着河岸看鸟",
        "desc": "在桥边停一会儿。\n傍晚能看到白鹭。",
        "user": {"nickName": "手帐作者"},
        "tagList": [{"name": "自然观察"}],
        "imageList": [
            {"url": f"//media.example.org/{n}.jpg", "infoList": [{"url": "/thumbnail.jpg"}]}
            for n in range(count)
        ],
    }
    data = {"noteData": note, "commentData": {"desc": "无关评论", "imageList": ["/avatar"]}}
    state = json.dumps({"LAUNCHER_SSR_STORE_PAGE_DATA": data}, ensure_ascii=False)
    return (
        '<title>小红书</title><meta property="og:image" content="/other-cover">'
        '<script>window.__INITIAL_STATE__={"note":{"title":"备用标题"}}</script>'
        "<script>window.__SETUP_SERVER_STATE__=" + state + ";</script>"
    )


class Device:
    def __init__(self, root):
        self.root = Path(root)
        self.offline = False
        self.configured = False
        self.auto = False
        self.loopback = False
        self.revision = 0
        self.calls = []
        self.pages = {}
        self.reply = ""
        self.page_callback = None
        self.chat_callback = None

    def isConfigured(self):
        return self.configured

    def isOffline(self):
        return self.offline

    def autoAi(self):
        return self.auto

    def offsetMinutes(self):
        return 480

    def page(self, url):
        self.calls.append(("page", url))
        if self.page_callback:
            self.page_callback()
        return self.pages.get(url, {"error": "暂时无法访问"})

    def image(self, url, referer):
        self.calls.append(("image", url, referer))
        body = b"\xff\xd8\xff" + url.encode("utf8")
        name = hashlib.sha256(body).hexdigest() + ".jpg"
        (self.root / "media" / name).write_bytes(body)
        return name

    def isLocalModel(self):
        return self.loopback

    def modelRevision(self):
        return self.revision

    def chat(self, body, attachments, revision):
        if self.revision != revision:
            raise ValueError("模型配置已变化")
        self.calls.append(("chat", json.loads(body), json.loads(attachments)))
        if self.chat_callback:
            self.chat_callback()
        return db.dumps(self.reply if isinstance(self.reply, dict) else {"text": self.reply})


class ParserTests(unittest.TestCase):
    def test_wechat_equations_keep_source_placement_and_ignore_og_preview(self):
        parsed = parse_document(MP, MATH_HTML)
        self.assertEqual(parsed["fetch_status"], "completed")
        self.assertEqual(parsed["images"], ["https://mp.weixin.qq.com/figure.jpg"])
        self.assertEqual(parsed["legacy_formula_images"], [])
        self.assertEqual(
            parsed["content"],
            "取底边$$b_1$$，高为$$h$$。\n\n$$\n"
            r"\displaystyle A = \frac{b_1 h}{2}"
            "\n$$\n\n再看下方示意图，比较两种计算方法。\n\n![配图](image:0)",
        )

    def test_wechat_leading_figure_takes_priority_over_separate_share_cover(self):
        html = """<meta property="og:image" content="/cropped.jpg">
        <div id="js_content">
        <section><span><img data-src="/original.png"></span></section>
        <p>图中各项的关系可由<span data-formula="x+y"></span>得到。</p></div>"""
        self.assertEqual(
            parse_document(MP, html)["images"], ["https://mp.weixin.qq.com/original.png"]
        )
        without_figure = html.replace('<img data-src="/original.png">', "")
        self.assertEqual(
            parse_document(MP, without_figure)["images"], ["https://mp.weixin.qq.com/cropped.jpg"]
        )

    def test_equations_do_not_exhaust_gallery_and_legacy_check_is_bounded(self):
        body = "".join(
            f'<span data-formula="x_{n % 4}"><img data-src="/{n}.png"></span>' for n in range(253)
        )
        figures = "".join(f'<img src="/plot-{n}.jpg">' for n in range(14))
        html = f'<div id="js_content"><p>{body}</p>{figures}</div>'
        parsed = parse_document(MP, html, check_legacy_images=True)
        self.assertEqual(
            parsed["content"].split("\n\n"),
            [" ".join(f"$$x_{n % 4}$$" for n in range(253))]
            + [f"![配图](image:{n})" for n in range(12)],
        )
        self.assertEqual(
            parsed["images"], [f"https://mp.weixin.qq.com/plot-{n}.jpg" for n in range(12)]
        )
        self.assertEqual(
            parsed["legacy_formula_images"],
            [f"https://mp.weixin.qq.com/{n}.png" for n in range(8)],
        )

    def test_equation_attributes_mathml_and_katex_do_not_duplicate_the_visual_copy(self):
        html = r"""<article>
        <p>开头<img data-tex="\(\alpha_i^{*} &lt; \beta_j\)" src="/1">中间
        <math alttext="c^2"><msup>副本</msup></math>最后。</p>
        <span class="katex-display"><span class="katex"><math><semantics>
        <annotation encoding="application/x-tex">x = \sqrt{1 + y^2}</annotation>
        </semantics></math><span>副本</span></span></span>
        <img class="math-formula" src="/2" alt="\[r = 2a\]">
        <img alt="图示" src="/keep.jpg" width="35">
        </article>"""
        result = parse_document("https://example.org/math", html)
        self.assertIn(r"开头$$\alpha_i^{*} < \beta_j$$中间", result["content"])
        self.assertIn("$$c^2$$最后。", result["content"])
        self.assertIn("$$\nx = \\sqrt{1 + y^2}\n$$", result["content"])
        self.assertIn("$$\nr = 2a\n$$", result["content"])
        self.assertNotIn("副本", result["content"])
        self.assertEqual(result["content"].count("$$"), 8)
        self.assertEqual(result["images"], ["https://example.org/keep.jpg"])

    def test_equations_in_tables_and_ordinary_code(self):
        html = r"""<div id="js_content"><table>
        <tr><th>项目</th><th>字母</th></tr>
        <tr><td>大小</td><td><span data-formula="|X_i| &amp; \|v\|"></span></td></tr>
        </table><p>价格 $5 和 $6。</p>
        <pre><code><span data-formula="ignored">x_1</span></code></pre></div>"""
        body = parse_document(MP, html)["content"]
        self.assertIn(r"$$\vert X_i\vert  & \Vert v\Vert $$", body)
        self.assertIn("价格 $5 和 $6。", body)
        self.assertIn("x_1", body)
        self.assertNotIn("ignored", body)

    def test_tex_does_not_turn_into_topics_or_obscure_numeric_results(self):
        body = r"达到 $$98.5\%$$。向量 $$\boldsymbol{z}_t$$。" * 6
        plain = graph_service.text_only(body)
        self.assertIn("98.5%", plain)
        self.assertNotIn("boldsymbol", plain)
        self.assertNotIn("boldsymbol", graph_service.extract_topics("向量", body))

    def test_wechat(self):
        a = parse_document(MP, WECHAT_HTML)
        self.assertEqual(a["source_platform"], "wechat")
        self.assertEqual(a["title"], "怎样读完一本书")
        self.assertEqual(a["author"], "森林书店")
        self.assertIn("## 准备", a["content"])
        self.assertIn("https://mp.weixin.qq.com/plan", a["content"])
        self.assertEqual(a["images"], ["https://img.example.org/leaf.jpg"])
        self.assertIn("![配图](image:0)\n\n说明", a["content"])
        self.assertNotRegex(a["content"], "相关推荐|javascript|脚本|评论|示例文章")
        self.assertEqual(a["fetch_status"], "completed")

    def test_short_article_linked_figure_caption_table_and_repeated_image(self):
        html = """<article><p>开头</p><figure><a href="/large">
        <img src="blank" data-original="/a" alt="](https://other.example)">
        </a><figcaption>图注</figcaption></figure>
        <table><tr><th>名称</th></tr><tr><td>左<img data-lazy-src="/b">右</td></tr></table>
        <p>再看<img src="/a">最后</p><img width="1" src="/a">
        <img image-slot="1" src="javascript:void(0)"></article>"""
        parsed = parse_document("https://example.org/news", html)
        self.assertEqual(parsed["images"], ["https://example.org/a", "https://example.org/b"])
        self.assertEqual(parsed["fetch_status"], "completed")
        self.assertTrue(parsed["content"].startswith("开头\n\n![配图](image:0)\n\n图注"))
        self.assertIn("| 左![配图](image:1)右 |", parsed["content"])
        self.assertTrue(parsed["content"].endswith("再看![配图](image:0)最后"))
        self.assertEqual(parsed["content"].count("![配图]"), 3)
        self.assertNotIn("https://", parsed["content"])

    def test_linked_caption_is_clickable_separately_from_photo(self):
        html = """<article><p>之前</p><a href="/story"><img data-original-src="/photo">
        图一</a><p>之后</p></article>"""
        parsed = parse_document("https://example.org/news", html)
        self.assertEqual(parsed["images"], ["https://example.org/photo"])
        self.assertIn("![配图](image:0)", parsed["content"])
        self.assertIn("[图一](https://example.org/story)", parsed["content"])
        self.assertNotIn("[![配图]", parsed["content"])

    def test_wechat_after_large_script_and_style(self):
        padding = (
            '<ScRiPt data-test=">">const s = "<div id=js_content>";'
            + "x" * 3_600_000
            + "</ScRiPt><style>"
            + "y" * 700_000
            + "</style>"
        )
        html = WECHAT_HTML.replace("</head>", padding + "</head>")
        self.assertGreater(html.index('id="js_content"'), 4 * 1024 * 1024)
        self.assertEqual(parse_document(MP, html), parse_document(MP, WECHAT_HTML))

    def test_wechat_article_images_take_priority_over_backgrounds(self):
        decorations = '<img class="__bg_gif" src="/blank.gif">' + (
            '<img class="js_img_placeholder" src="/number.png">' * 10
        )
        html = WECHAT_HTML.replace("<section>", "<section>" + decorations)
        result = parse_document(MP, html)
        self.assertEqual(result["images"][0], "https://img.example.org/leaf.jpg")
        self.assertNotIn("https://mp.weixin.qq.com/blank.gif", result["images"])
        self.assertEqual(result["content"], parse_document(MP, WECHAT_HTML)["content"])

    def test_excessively_nested_page_does_not_return_a_prefix(self):
        with self.assertRaisesRegex(ValueError, "结构过于复杂"):
            parse_document(MP, WECHAT_HTML + "<section>" * 300)

    def test_article_crossing_old_cutoff_keeps_last_paragraph_and_photo(self):
        start = "这是文章开头的段落，旧版本能够读取这段话，却没有读到文末。"
        end = "最后一段有一条不能漏掉的重要结论。"
        html = (
            f"<article><h1>完整正文</h1><p>{start}</p>"
            + "<!--"
            + "a" * 3_550_000
            + "-->"
            + f'<p>{end}</p><img src="/last.jpg"></article>'
        )
        result = parse_document("https://example.org/article", html)
        self.assertEqual(result["fetch_status"], "completed")
        self.assertIn(start, result["content"])
        self.assertIn(end, result["content"])
        self.assertEqual(result["images"], ["https://example.org/last.jpg"])

    def test_large_page_does_not_lose_xhs_state_or_wechat_verification(self):
        padding = "<style>" + "x" * 3_550_000 + "</style>"
        self.assertEqual(parse_document(XHS, padding + XHS_HTML), parse_document(XHS, XHS_HTML))
        with self.assertRaisesRegex(ValueError, "微信.*验证"):
            parse_document(MP, padding + '<script>location.href="wappoc_appmsgcaptcha"</script>')
        # A redirect helper in a real article is not a verification screen.
        html = WECHAT_HTML.replace('id="js_content"', "id='js_content'")
        html += '<script>var url = "wappoc_appmsgcaptcha";</script>'
        self.assertEqual(parse_document(MP, html), parse_document(MP, WECHAT_HTML))

    def test_xhs_json_images_and_tags(self):
        a = parse_document(XHS, XHS_HTML)
        self.assertEqual(a["source_platform"], "xhs")
        self.assertEqual(a["author"], "走一走")
        self.assertEqual(a["title"], "徒步摄影小技巧")
        self.assertEqual(a["tags"], ["摄影"])
        self.assertIn("光线", a["content"])
        self.assertEqual(
            a["images"], ["https://media.example.org/a.jpg", "https://media.example.org/b.jpg"]
        )

    def test_mobile_xhs_launcher_gallery_and_limit(self):
        for count in (1, 11, 12, 16):
            with self.subTest(count=count):
                result = parse_document(XHS, mobile_xhs(count))
                self.assertEqual(result["title"], "沿着河岸看鸟")
                self.assertEqual(result["content"], "在桥边停一会儿。\n傍晚能看到白鹭。")
                self.assertEqual(result["author"], "手帐作者")
                self.assertEqual(result["tags"], ["自然观察"])
                self.assertEqual(result["fetch_status"], "completed")
                self.assertEqual(
                    result["images"],
                    [f"https://media.example.org/{n}.jpg" for n in range(min(count, 12))],
                )

    def test_mobile_xhs_initial_state_preserves_quoted_undefined(self):
        html = """<script>window.__INITIAL_STATE__ = {"unused":undefined,
          "noteData":{"data":{"noteData":{"noteId":"n1","title":"记录",
          "desc":"字符串 undefined 保持原样。","user":{"nickName":"秋天"}}}}};
          document.write("无关脚本");</script>"""
        result = parse_document(XHS, html)
        self.assertEqual(result["content"], "字符串 undefined 保持原样。")
        self.assertEqual(result["author"], "秋天")

    def test_xhs_chooses_one_full_size_url_per_picture(self):
        html = """<script>window.__INITIAL_SSR_STATE__={"note":{
          "desc":"照片合集","tagList":false,"imageList":[
            {"url":"javascript:void(0)", "infoList":[
              {"imageScene":"H5_PRV","url":"/thumbnail.jpg"},
              {"imageScene":"H5_DTL","url":"/large.jpg"}]},
            {"urlDefault":"/large.jpg", "url":"/duplicate-thumb.jpg"},
            {"url":"/second.jpg","infoList":1}]}}</script>"""
        self.assertEqual(
            parse_document(XHS, html)["images"],
            [
                "https://www.xiaohongshu.com/large.jpg",
                "https://www.xiaohongshu.com/second.jpg",
            ],
        )

    def test_mobile_xhs_visible_content_without_page_data(self):
        html = """
        <title>小红书</title><div class="note-view-container">
        <div class="image-gallery-container">
          <div class="note-image-box"><img src="/full.jpg"></div>
          <div class="note-image-box"><img data-src="/second.jpg"></div>
        </div>
        <div class="author-username">一位作者</div><img src="/avatar">
        <div class="content-container"><div class="title">晚风</div>
          <div class="author-desc-content"><span>河边散步</span><br>拍下一幅晚霞</div>
        </div><div class="comments">另一条评论<img src="/comment"></div>
        </div><script>window.__INITIAL_STATE__={}</script>"""
        result = parse_document(XHS, html)
        self.assertEqual(result["title"], "晚风")
        self.assertEqual(result["author"], "一位作者")
        self.assertEqual(result["content"], "河边散步\n拍下一幅晚霞")
        self.assertEqual(
            result["images"],
            ["https://www.xiaohongshu.com/full.jpg", "https://www.xiaohongshu.com/second.jpg"],
        )

    def test_xhs_never_substitutes_a_recommended_note(self):
        with self.assertRaisesRegex(ValueError, "公开笔记"):
            parse_document(
                "https://www.xiaohongshu.com/discovery/item/different",
                mobile_xhs().replace(
                    '<script>window.__INITIAL_STATE__={"note":{"title":"备用标题"}}</script>', ""
                ),
            )
        html = XHS_HTML.replace('"firstNoteId":"n1"', '"firstNoteId":"n0"')
        self.assertEqual(parse_document(XHS, html)["title"], "徒步摄影小技巧")

    def test_xhs_non_json_state_and_no_execution(self):
        html = """<script>window.__INITIAL_STATE__={note:{title:'夜拍', desc:'城市摄影', other:undefined}}</script>"""
        a = parse_document(XHS, html)
        self.assertEqual(a["title"], "夜拍")
        self.assertEqual(a["content"], "城市摄影")

    def test_preview_only(self):
        a = parse_document(
            XHS,
            '<title>拍照手记 - 小红书</title><meta property="og:description" content="落日晚霞">',
        )
        self.assertEqual(a["title"], "拍照手记")
        self.assertEqual(a["fetch_status"], "partial")
        self.assertEqual(a["content"], "落日晚霞")

    def test_verification_and_empty_pages(self):
        for url, html in [
            (MP, "<title>环境异常</title>完成验证后继续访问"),
            (MP, '<script>location.href="wappoc_appmsgcaptcha"</script>'),
            (XHS, "<title>登录后查看</title>"),
            (XHS, ""),
        ]:
            with self.subTest(html=html), self.assertRaises(ValueError):
                parse_document(url, html)

    def test_generic_site(self):
        a = parse_document(
            "https://read.example.org/posts/1",
            "<article><h1>写作</h1><p>今天阅读了朋友写的文章，我们决定一起探讨城市设计的新发现。</p></article>",
        )
        self.assertEqual(a["title"], "写作")
        self.assertNotIn("写作", a["content"])
        self.assertIn("城市设计", a["content"])

    def test_editorial_ranking_skips_first_article_card(self):
        text = "每周选一个傍晚去街区散步，试试用不同的视角观察同一座城市。"
        html = '<article><a href="/next">导航推荐：这是一篇很长但与正文无关的推荐文章</a></article>'
        html += '<main><div class="custom">' + "<p>" + text + "</p><p>" + text + "</p></div>"
        html += '<article><a href="/next">无关文章</a></article></main>'
        content = parse_document("https://news.example.org/page", html)["content"]
        self.assertIn(text, content)
        self.assertNotIn("无关", content)

    def test_xhs_platform_promotion_is_not_an_article(self):
        with self.assertRaises(ValueError):
            parse_document(
                XHS,
                '<title>小红书</title><meta name="description" content="在小红书，分享照片和视频，平台介绍">',
            )

    def test_short_notes_form_meaningful_threads(self):
        a = "读完一本书，留下三个问题。"
        b = "阅读时记下问题，周末回顾阅读笔记。"
        c = "清单管理让我的日程更有条理"
        self.assertIn("阅读", graph_service.extract_topics(a, a))
        self.assertIn("阅读", graph_service.extract_topics(b, b))
        self.assertNotIn("记下", graph_service.extract_topics(b, b))
        self.assertIn("效率", graph_service.extract_topics(c, c))
        self.assertNotIn("单管", graph_service.extract_topics(c, c))
        self.assertIn("记下", graph_service.extract_topics(b, b, ["记下"]))
        note = "读完一本书，我会回顾三个问题，再用自己的话整理阅读笔记。"
        topics = graph_service.extract_topics(note, note)
        self.assertEqual(set(topics), {"阅读", "知识管理"})
        self.assertNotIn("mittag", graph_service.extract_topics("mittag", "mittag"))
        self.assertIn("mittag", graph_service.extract_topics("mittag", "mittag morgen mittag"))
        self.assertIn("我会", graph_service.extract_topics(note, note, ["我会"]))

    def test_unfamiliar_nouns_and_offline_excerpts(self):
        title = "量子力学入门"
        body = "量子力学讨论微观体系。学习量子力学需要了解波函数。"
        self.assertIn("量子力学", graph_service.extract_topics(title, body))
        self.assertFalse(
            graph_service.extract_topics("Example Domain", "This is a test. It is only a test.")
        )
        from app.services.language import highlights

        long = "".join(
            f"这是第{i}次观察，苔藓生长在树木和石头表面，提示了森林的湿度和光照情况。"
            for i in range(9)
        )
        selected = highlights(long, ["森林"])
        self.assertTrue(1 <= len(selected) <= 3)
        self.assertTrue(all(s in long for s in selected))

    def test_share_links_and_hosts(self):
        for host in ("mp.weixin.qq.com", "weixin.qq.com"):
            self.assertEqual(parser_service.detect_platform("https://" + host + "/s/3"), "wechat")
        self.assertEqual(
            parser_service.detect_platform("https://weixin.qq.com.example.org/s/3"), "other"
        )
        self.assertEqual(parser_service.detect_platform("https://m.xiaohongshu.com/n"), "xhs")
        self.assertEqual(extract_url_from_text("转发 " + SHORT + "。复制到小红书"), SHORT)
        self.assertEqual(
            extract_url_from_text("测试 " + MP + "?a=1&b=2) 还有一篇"), MP + "?a=1&b=2"
        )
        self.assertIsNone(extract_url_from_text("只是随笔"))
        self.assertEqual(extract_url_from_text(SHORT + "复制后打开"), SHORT)
        self.assertEqual(
            extract_url_from_text("https://zh.wikipedia.org/wiki/知识图谱。"),
            "https://zh.wikipedia.org/wiki/知识图谱",
        )

    def test_deduplication(self):
        self.assertEqual(
            canonical(XHS + "?xsec_token=foo"),
            canonical("https://xiaohongshu.com/discovery/item/n1?ref=abc"),
        )
        self.assertEqual(canonical(MP + "?scene=3"), canonical(MP + "?mid=9"))
        a = "https://mp.weixin.qq.com/s?__biz=abc&mid=800&idx=2"
        self.assertEqual(canonical(a + "&sn=44"), canonical(a + "&scene=33"))
        self.assertNotEqual(canonical(a), canonical(a[:-1] + "1"))
        self.assertEqual(
            canonical("https://A.test/post?utm_medium=aa&x=2#test"),
            canonical("https://a.test/post?x=2"),
        )
        self.assertNotEqual(
            canonical("https://a.test/#/post/1"), canonical("https://a.test/#/post/2")
        )

    def test_reject_unsupported_urls(self):
        for url in [
            "ftp://example.org",
            "file:///a",
            "javascript:foo",
            "https://user:pw@host.test/a",
            "https://example.org:a/",
            "http://",
            "https://example.org/a b",
            "http://aa\\bb",
        ]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                safe_url(url)


class LibraryTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = root.name
        main.initialize(self.root)
        self.device = Device(self.root)

    def call(self, op, **kwargs):
        result = json.loads(main.call(self.root, self.device, op, db.dumps(kwargs)))
        if not result["ok"]:
            raise ValueError(result["error"])
        return result["data"]

    def save(self, **fields):
        return self.call("save", **fields)["id"]

    def get(self, aid):
        return self.call("article", id=aid)

    def step(self):
        return main.step(self.root, self.device)

    def test_eleven_wechat_figures_on_first_save_refresh_and_offline_restore(self):
        parts = [
            f'<p>段落{i}。</p><figure><span leaf=""><img class="rich_pages wxw-img" '
            f'data-src="//img.example.org/{i}.png" src="/loading"></span></figure>'
            f"<p><strong>图注{i}。</strong></p>"
            for i in range(11)
        ]
        html = (
            '<meta property="og:image" content="/share.jpg"><div id="js_content"><section>'
            + "".join(parts)
            + "<p>最后一段。</p></section></div>"
        )
        urls = [f"https://img.example.org/{i}.png" for i in range(11)]
        files = [self.device.image(url, MP) for url in urls]
        expected = (
            "".join(
                f"段落{i}。\n\n![配图](media/{name})\n\n**图注{i}。**\n\n"
                for i, name in enumerate(files)
            )
            + "最后一段。"
        )
        self.device.pages[MP] = {"url": MP, "html": html}
        self.device.calls.clear()
        fresh = self.save(url=MP)
        self.assertTrue(self.step())
        self.assertEqual(self.get(fresh)["clean_content"], expected)
        self.assertEqual(self.get(fresh)["images"], files)
        self.assertEqual([c[1] for c in self.device.calls if c[0] == "image"], urls)

        # A previously saved article contains an unpositioned gallery and a manual attachment.
        manual = self.device.image("https://img.example.org/mine.png", MP)
        url = MP + "-old"
        self.device.pages[url] = {"url": url, "html": html}
        aid = self.save(
            url=url,
            clean_content="旧版纯文字",
            images=[manual, *files[:8]],
            manual_tags=["收藏夹"],
            reflection="保留想法",
        )
        self.call("update", id=aid, data={"is_favorited": True})
        for _ in range(2):
            self.call("job", id=aid, action="fetch")
            self.assertTrue(self.step())
            self.assertEqual(self.get(aid)["images"], [manual, *files])
            self.assertEqual(self.get(aid)["clean_content"], expected)
        self.device.offline = True
        main.initialize(self.root)
        self.assertEqual(self.get(aid)["clean_content"], expected)
        path = Path(self.root) / "pictures.zip"
        self.assertEqual(backup.export_bundle(self.root, path), {"articles": 2, "images": 12})
        with tempfile.TemporaryDirectory() as output:
            main.initialize(output)
            self.assertEqual(backup.import_bundle(output, path)["added"], 2)
            with db.connect(output) as c:
                article = db.get_article(c, aid)
                self.assertEqual(article["clean_content"], expected)
                self.assertEqual(article["images"], [manual, *files])
                self.assertTrue(article["is_favorited"])
                self.assertEqual(article["manual_tags"], ["收藏夹"])
                self.assertEqual(article["reflection"], "保留想法")

    def test_missing_or_duplicate_download_never_shifts_another_figure(self):
        html = """<div id="js_content"><p>第一段<img src="/one"></p>
        <p>第二段<img src="/fail"></p><p>第三段<img src="/three"></p>
        <p>再看<img src="/one">同一张<img src="/alias"></p></div>"""
        self.device.pages[MP] = {"url": MP, "html": html}
        store = self.device.image

        def download(link, ref):
            if link.endswith("/fail"):
                return ""
            return store(link.replace("/alias", "/one"), ref)

        self.device.image = download
        aid = self.save(url=MP)
        self.assertTrue(self.step())
        article = self.get(aid)
        first, third = article["images"]
        self.assertEqual(
            article["clean_content"],
            f"第一段![配图](media/{first})\n\n第二段〔配图未保存〕\n\n"
            f"第三段![配图](media/{third})\n\n再看![配图](media/{first})同一张![配图](media/{first})",
        )

    def test_local_figure_filenames_are_not_prose_or_sent_to_the_model(self):
        self.device.configured = True
        image = self.device.image("https://example.org/private", "")
        text = "段落" * 120
        body = text + f"\n\n![配图](media/{image})\n\n结束。"
        aid = self.save(title="示例", clean_content=body, images=[image])
        self.assertEqual(self.get(aid)["word_count"], len(text) + 2)
        self.assertNotIn("media/", self.call("snapshot")["items"][0]["summary"])
        self.assertEqual(graph_service.text_only(body[:265]), text)
        self.device.reply = '{"summary":"已整理"}'
        self.call("job", id=aid, action="ai")
        self.assertTrue(self.step())
        self.assertEqual(self.device.calls[-1][0], "chat")
        self.assertNotIn(image, db.dumps(self.device.calls[-1]))
        self.assertEqual(self.get(aid)["clean_content"], body)

    def test_retry_keeps_source_order_and_refresh_does_not_detach_saved_figures(self):
        html = '<div id="js_content"><p>甲<img src="/a"></p><p>乙<img src="/b"></p></div>'
        self.device.pages[MP] = {"url": MP, "html": html}
        store = self.device.image
        attempts = []

        def download(link, ref):
            attempts.append(link[-1])
            if link.endswith("/a") and attempts.count("a") != 2:
                return ""
            return store(link, ref)

        self.device.image = download
        aid = self.save(url=MP)
        self.assertTrue(self.step())
        saved = self.get(aid)
        self.assertEqual(attempts, ["a", "b", "a"])
        first, second = saved["images"]
        self.assertEqual(
            saved["clean_content"], f"甲![配图](media/{first})\n\n乙![配图](media/{second})"
        )
        self.call("job", id=aid, action="fetch")
        self.assertTrue(self.step())
        refreshed = self.get(aid)
        self.assertEqual(attempts, ["a", "b", "a"] * 2)
        self.assertIn("已保留", refreshed["fetch_error"])
        self.assertEqual(refreshed["images"], saved["images"])
        self.assertEqual(refreshed["clean_content"], saved["clean_content"])

    def test_equations_offline_restore_and_no_new_preview_downloads(self):
        self.device.pages[MP] = {"url": MP, "html": MATH_HTML}
        aid = self.save(url=MP)
        self.assertTrue(self.step())
        self.assertEqual(
            self.device.calls, [("page", MP), ("image", "https://mp.weixin.qq.com/figure.jpg", MP)]
        )
        self.device.offline = True
        main.initialize(self.root)
        body = self.get(aid)["clean_content"]
        self.assertEqual(
            body,
            parse_document(MP, MATH_HTML)["content"].replace(
                "image:0", "media/" + self.get(aid)["images"][0]
            ),
        )
        path = Path(self.root) / "math.zip"
        self.assertEqual(backup.export_bundle(self.root, path), {"articles": 1, "images": 1})
        with tempfile.TemporaryDirectory() as output:
            main.initialize(output)
            self.assertEqual(backup.import_bundle(output, path)["added"], 1)
            with db.connect(output) as c:
                self.assertEqual(db.get_article(c, aid)["clean_content"], body)

    def test_refresh_replaces_only_matching_legacy_equation_images(self):
        manual, stale, figure = (
            self.device.image("https://mp.weixin.qq.com/" + name, MP)
            for name in ("mine.png", "inline.png", "figure.jpg")
        )
        aid = self.save(
            url=MP,
            title="手动标题",
            manual_tags=["平面几何"],
            reflection="值得练习",
            clean_content="旧正文",
            images=[manual, stale, figure],
        )
        self.call("update", id=aid, data={"is_favorited": True})
        other = self.save(images=[stale])
        self.device.pages[MP] = {"url": MP, "html": MATH_HTML}
        self.call("job", id=aid, action="fetch")
        self.assertTrue(self.step())
        current = self.get(aid)
        self.assertEqual(current["images"], [manual, figure])
        self.assertEqual(current["title"], "手动标题")
        self.assertEqual(current["manual_tags"], ["平面几何"])
        self.assertTrue(current["is_favorited"])
        self.assertEqual(current["reflection"], "值得练习")
        self.assertIn("$$b_1$$", current["clean_content"])
        self.assertEqual(self.get(other)["images"], [stale])
        self.assertTrue((Path(self.root) / "media" / stale).is_file())
        self.device.calls.clear()
        self.call("job", id=aid, action="fetch")
        self.assertTrue(self.step())
        self.assertEqual(
            self.device.calls, [("page", MP), ("image", "https://mp.weixin.qq.com/figure.jpg", MP)]
        )
        self.assertEqual(self.get(aid)["images"], [manual, figure])

    def test_equation_image_without_tex_is_bound_to_its_own_offline_file(self):
        page = """<div id="js_content"><p>起点<span class="inline-equation">
        <span><img alt="公式" data-src="/small"></span></span>终点</p>
        <img class="block-equation" data-src="/large">
        <img class="inline-equation" src="/fail"><img src="/keep"></div>"""
        self.device.pages[MP] = {"url": MP, "html": page}
        store = self.device.image
        self.device.image = lambda link, ref: "" if link.endswith("/fail") else store(link, ref)
        aid = self.save(url=MP)
        self.assertTrue(self.step())
        article = self.get(aid)
        self.assertEqual(len(article["images"]), 3)
        inline, block, figure = article["images"]
        self.assertIn(f"起点![行内公式](media/{inline})终点", article["clean_content"])
        self.assertIn(f"![独立公式](media/{block})", article["clean_content"])
        self.assertIn("〔公式图片未保存〕", article["clean_content"])
        self.assertTrue(article["clean_content"].endswith(f"![配图](media/{figure})"))
        self.assertNotIn("image:", article["clean_content"])

    def test_legacy_image_only_article_and_unavailable_preview(self):
        stale = self.device.image("https://mp.weixin.qq.com/inline.png", MP)
        unverified = self.device.image("https://mp.weixin.qq.com/height.png", MP)
        aid = self.save(url=MP, images=[stale, unverified], fetch=False)
        self.device.pages[MP] = {"url": MP, "html": MATH_HTML}
        store = self.device.image
        self.device.image = lambda url, ref: "" if url.endswith("height.png") else store(url, ref)
        self.call("job", id=aid, action="fetch")
        self.assertTrue(self.step())
        article = self.get(aid)
        self.assertNotIn(stale, article["images"])
        self.assertIn(unverified, article["images"])
        self.assertEqual(
            article["clean_content"],
            parse_document(MP, MATH_HTML)["content"].replace(
                "image:0", "media/" + article["images"][-1]
            ),
        )

    def test_durable_offline_and_recovery(self):
        self.device.offline = True
        aid = self.save(url=MP, title="我的标题", reflection="值得再读")
        self.assertEqual(self.get(aid)["fetch_status"], "pending")
        self.assertFalse(self.step())
        self.assertEqual(self.device.calls, [])
        main.initialize(self.root)
        self.assertEqual(self.get(aid)["reflection"], "值得再读")
        self.device.offline = False
        self.device.pages[MP] = {"url": MP, "html": WECHAT_HTML}
        self.assertTrue(self.step())
        self.assertFalse(self.step())
        a = self.get(aid)
        self.assertEqual(a["fetch_status"], "completed")
        self.assertEqual(a["title"], "我的标题")
        self.assertEqual(a["author"], "森林书店")
        self.assertEqual(a["ai_status"], "none")
        self.assertTrue(a["word_count"] > 20)
        self.assertEqual(len(a["images"]), 1)
        self.assertIn(f"![配图](media/{a['images'][0]})", a["clean_content"])
        self.assertNotIn("chat", [c[0] for c in self.device.calls])

    def test_duplicate_never_replaces_original(self):
        aid = self.save(url=MP, title="原记录", fetch=False)
        result = self.call("save", url=MP + "?utm_source=1", title="新记录")
        self.assertEqual(result, {"id": aid, "duplicate": True})
        self.assertEqual(self.get(aid)["title"], "原记录")
        self.assertFalse(self.step())

    def test_parallel_idempotence(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            ids = list(
                pool.map(
                    lambda i: self.save(url=MP + "?utm_campaign=" + str(i), fetch=False), range(15)
                )
            )
        self.assertEqual(len(set(ids)), 1)
        self.assertEqual(len(self.call("snapshot")["items"]), 1)

    def test_redirect_preserves_original_and_records_alias(self):
        self.device.pages[SHORT] = {"url": XHS + "?xsec_token=public", "html": XHS_HTML}
        aid = self.save(url=SHORT)
        self.step()
        a = self.get(aid)
        self.assertEqual(a["url"], SHORT)
        self.assertEqual(a["title"], "徒步摄影小技巧")
        self.assertEqual(self.save(url=XHS), aid)
        self.assertIn("摄影", [t["name"] for t in a["tags"]])

    def test_mobile_short_link_retry_saves_all_photos_once(self):
        short = "https://xhslink.com/o/fixture"
        url = "https://www.xiaohongshu.com/discovery/item/n1?xsec_token=mock"
        self.device.pages[short] = {"url": url, "html": "<title>小红书</title>"}
        aid = self.save(url=short, manual_tags=["周末"], reflection="下周再看")
        self.assertTrue(self.step())
        self.assertEqual(self.get(aid)["fetch_status"], "failed")
        self.device.pages[short] = {"url": url, "html": mobile_xhs()}
        self.call("job", id=aid, action="fetch")
        self.assertTrue(self.step())
        self.device.offline = True
        main.initialize(self.root)
        article = self.get(aid)
        self.assertEqual(article["fetch_status"], "completed")
        self.assertEqual(article["fetch_error"], "")
        self.assertEqual(article["reflection"], "下周再看")
        self.assertIn("周末", article["manual_tags"])
        self.assertEqual(article["url"], short)
        self.assertEqual(len(set(article["images"])), 11)
        self.assertEqual(len([c for c in self.device.calls if c[0] == "image"]), 11)
        self.assertEqual(self.save(url=XHS), aid)
        self.assertEqual(len(self.call("snapshot")["items"]), 1)

    def test_failed_fetch_retry_manual_fallback(self):
        aid = self.save(url=MP)
        self.step()
        self.assertEqual(self.get(aid)["fetch_status"], "failed")
        self.call("update", id=aid, data={"clean_content": "亲手保存的正文"})
        self.device.pages[MP] = {
            "url": MP,
            "html": '<title>验证</title><meta name="description" content="片段">',
        }
        self.call("job", id=aid, action="fetch")
        self.step()
        self.assertEqual(self.get(aid)["clean_content"], "亲手保存的正文")
        self.assertEqual(self.get(aid)["fetch_status"], "failed")
        self.device.pages[MP] = {"url": MP, "html": WECHAT_HTML}
        self.call("job", id=aid, action="fetch")
        self.step()
        self.assertIn("目录", self.get(aid)["clean_content"])

    def test_large_page_retry_keeps_original_favorite(self):
        message = "网页解压后超过 20 MiB，链接已保留，可补充正文或截图"
        self.device.pages[MP] = {"error": message}
        aid = self.save(url=MP, title="自定标题", reflection="留给周末", manual_tags=["读书会"])
        self.assertTrue(self.step())
        self.assertEqual(self.get(aid)["fetch_error"], message)
        self.assertEqual(self.get(aid)["fetch_status"], "failed")
        main.initialize(self.root)
        tail = ("</script>" + WECHAT_HTML).encode()
        head = b"<script>"
        padding = 20 * 1024 * 1024 - len(head) - len(tail)
        html = head + b"a" * padding + tail
        self.device.pages[MP] = {"url": MP, "html": html, "charset": "UTF-8"}
        self.call("job", id=aid, action="fetch")
        self.assertTrue(self.step())
        a = self.get(aid)
        self.assertEqual(a["fetch_status"], "completed")
        self.assertEqual(a["fetch_error"], "")
        self.assertIn("阅读计划", a["clean_content"])
        self.assertEqual(a["title"], "自定标题")
        self.assertEqual(a["reflection"], "留给周末")
        self.assertIn("读书会", a["manual_tags"])
        self.assertEqual(a["url"], MP)
        self.assertEqual(len(self.call("snapshot")["items"]), 1)

    def test_xhs_state_after_old_limit_from_utf8_buffer(self):
        padding = b"<style>" + b"x" * (9 * 1024 * 1024) + b"</style>"
        page = padding + mobile_xhs().encode()
        self.device.pages[SHORT] = {"url": XHS, "html": memoryview(page), "charset": "UTF-8"}
        aid = self.save(url=SHORT)
        self.assertTrue(self.step())
        article = self.get(aid)
        self.assertEqual(article["fetch_status"], "completed")
        self.assertEqual(article["title"], "沿着河岸看鸟")
        self.assertEqual(article["author"], "手帐作者")
        self.assertEqual(len(article["images"]), 11)

    def test_byte_pages_use_detected_charset_and_default_to_utf8(self):
        for i, (encoding, label) in enumerate(
            [("gb18030", "GB18030"), ("utf-8", None), ("utf-8", "unknown-charset")]
        ):
            url = f"{MP}-{i}"
            self.device.pages[url] = {
                "url": url,
                "html": WECHAT_HTML.encode(encoding),
                "charset": label,
            }
            aid = self.save(url=url)
            self.assertTrue(self.step())
            result = self.get(aid)
            self.assertEqual(result["title"], "怎样读完一本书")
            self.assertIn("目录", result["clean_content"])

    def test_edit_while_fetching_wins(self):
        aid = self.save(url=MP)
        self.device.pages[MP] = {"url": MP, "html": WECHAT_HTML}
        self.device.page_callback = lambda: self.call(
            "update", id=aid, data={"clean_content": "手写正文"}
        )
        self.step()
        self.assertEqual(self.get(aid)["clean_content"], "手写正文")
        self.assertFalse(self.step())

    def test_cancel_and_delete_during_job(self):
        aid = self.save(url=MP)
        self.call("job", id=aid, action="cancel")
        self.assertFalse(self.step())
        self.call("job", id=aid, action="fetch")
        self.device.page_callback = lambda: self.call("delete", id=aid)
        self.step()
        self.assertFalse(self.call("snapshot")["items"])
        self.assertFalse(self.step())

    def test_merging_a_duplicate_preserves_content_and_tags(self):
        aid = self.save(
            url=MP,
            title="第一版",
            reflection="旧想法",
            manual_tags=["日记"],
            clean_content="旧内容",
        )
        data = dict(
            url=MP + "?scene=9",
            reflection="新的感受",
            manual_tags=["阅读", "日记"],
            clean_content="新增段落",
        )
        self.assertTrue(self.call("save", **data)["duplicate"])
        self.assertEqual(self.get(aid)["reflection"], "旧想法")
        for _ in range(2):
            self.call("merge", id=aid, data=data)
        result = self.get(aid)
        self.assertEqual(result["reflection"], "旧想法\n\n新的感受")
        self.assertEqual(result["clean_content"], "旧内容\n\n新增段落")
        self.assertEqual(result["manual_tags"], ["日记", "阅读"])
        with self.assertRaises(ValueError):
            self.call("merge", id=aid, data=dict(url=XHS))
        self.assertEqual(self.get(aid)["title"], "第一版")

    def test_redirect_collapses_only_untouched_links(self):
        original = self.save(url=XHS, clean_content="第一篇笔记")
        self.device.pages[SHORT] = {"url": XHS, "html": XHS_HTML}
        temporary = self.save(url=SHORT)
        self.step()
        state = self.call("snapshot")
        self.assertEqual(len(state["items"]), 1)
        self.assertEqual(state["redirects"][temporary], original)
        self.assertEqual(self.save(url=SHORT), original)
        self.assertEqual(self.get(original)["clean_content"], "第一篇笔记")
        variant = SHORT + "-another"
        self.device.pages[variant] = {"url": XHS, "html": XHS_HTML}
        keep = self.save(url=variant, reflection="别丢掉这句话")
        self.step()
        self.assertEqual(self.get(keep)["reflection"], "别丢掉这句话")
        self.assertEqual(self.get(keep)["fetch_status"], "failed")

    def test_hidden_automatic_tags_are_reversible_and_survive_backup(self):
        aid = self.save(title="相机", clean_content="摄影的光线与色彩")
        self.assertIn("摄影", self.get(aid)["suggested_tags"])
        self.call("update", id=aid, data={"hidden_tags": ["摄影"]})
        self.assertNotIn("摄影", [tag["name"] for tag in self.get(aid)["tags"]])
        name = Path(self.root) / "no-tags.zip"
        backup.export_bundle(self.root, name)
        self.call("delete", id=aid)
        backup.import_bundle(self.root, name)
        self.assertEqual(self.get(aid)["hidden_tags"], ["摄影"])
        self.call("update", id=aid, data={"hidden_tags": []})
        self.assertIn("摄影", [tag["name"] for tag in self.get(aid)["tags"]])

    def test_canceled_draft_removes_only_unused_pictures(self):
        keep = self.device.image("https://example.org/draft1", "")
        temp = self.device.image("https://example.org/draft2", "")
        self.save(images=[keep])
        self.call("releaseImages", images=[keep, temp, "../../no.sqlite"])
        self.assertTrue((Path(self.root) / "media" / keep).exists())
        self.assertFalse((Path(self.root) / "media" / temp).exists())

    def test_ocr_title_skips_clock_and_icons(self):
        name = self.device.image("https://example.org/ocr", "")
        a = self.get(
            self.save(
                images=[name],
                content_origin="image",
                clean_content="5:33 O   980\nBD  Q&\n\n让灵感有迹可循\n\n从一篇收藏开始",
            )
        )
        self.assertEqual(a["source_platform"], "image")
        self.assertEqual(a["title"], "让灵感有迹可循")

    def test_pause_network_during_fetch(self):
        aid = self.save(url=MP)
        self.device.page_callback = lambda: setattr(self.device, "offline", True)
        self.step()
        self.assertEqual(self.get(aid)["fetch_status"], "pending")
        self.device.page_callback = None
        self.device.offline = False
        self.device.pages[MP] = {"url": MP, "html": WECHAT_HTML}
        self.step()
        self.assertEqual(self.get(aid)["fetch_status"], "completed")

    def test_manual_tags_star_archive_and_full_text_search(self):
        aid = self.save(
            title="文摘",
            clean_content="A" * 1000 + "读书笔记 100%_x",
            reflection="明天回看",
            manual_tags=["读书", "读书", " #写作"],
        )
        other = self.save(title="另一个", clean_content="1000ABC")
        for term in ("100%", "%_", "_x", "明天回看", "读书笔记", "写作"):
            self.assertEqual(self.call("search", query=term), [aid])
        self.assertEqual(self.call("search", query="abc"), [other])
        card = self.get(aid)
        self.assertEqual(card["manual_tags"], ["读书", "写作"])
        self.assertNotIn("clean_content", self.call("snapshot")["items"][0])
        self.call("update", id=aid, data={"is_favorited": True, "status": "completed"})
        result = self.call("update", id=aid, data={"status": "archived"})
        self.assertEqual(result["previous_status"], "completed")
        self.assertTrue(result["is_favorited"])

    def test_relationship_precedence(self):
        first = self.save(title="路线一", manual_tags=["摄影"])
        second = self.save(title="路线二", manual_tags=["摄影"])
        edge = {"source": first, "target": second}
        self.assertEqual(self.call("snapshot")["edges"][0]["origin"], "local")
        self.call("link", **edge, relation_type="extends", relation_desc="进阶")
        self.call("update", id=first, data={"manual_tags": ["摄影", "徒步"]})
        e = self.call("snapshot")["edges"][0]
        self.assertEqual((e["origin"], e["relation_desc"]), ("manual", "进阶"))
        self.call("unlink", **edge)
        self.call("update", id=first, data={"manual_tags": ["摄影"]})
        self.assertEqual(self.call("snapshot")["edges"], [])
        self.call("link", **edge)
        self.assertEqual(len(self.call("snapshot")["edges"]), 1)
        self.call("delete", id=first)
        self.assertEqual(self.call("snapshot")["edges"], [])

    def test_graph_insights(self):
        self.assertTrue(self.call("insights")["empty"])
        for title in ("徒步带上相机", "读懂摄影", "野外摄影", "长跑后的休息", "个人日记"):
            self.save(title=title, clean_content=title + " 注意事项")
        insights = self.call("insights")
        self.assertFalse(insights["empty"])
        self.assertTrue(insights["stats"]["edges"] >= 1)
        self.assertEqual(insights["stats"]["articles"], 5)
        self.assertTrue(insights["hubs"])
        self.assertGreaterEqual(insights["stats"]["orphans"], 1)

    def test_ai_is_explicit_and_accepts_only_valid_references(self):
        self.device.configured = True
        other = self.save(title="森林", clean_content="一条山径", reflection="不要上传的想法")
        aid = self.save(title="我写的标题", clean_content="今日随笔", reflection="这也是私密想法")
        self.assertFalse(self.step())
        self.device.reply = "<think>草稿</think> 输出 " + db.dumps(
            {
                "title": "覆盖标题",
                "summary": "核心信息",
                "key_points": ["甲", None, "乙", {"text": "不可渲染"}],
                "tags": ["概念", "概念", "随笔"],
                "image_text": "未上传图片，不应出现",
                "edges": [
                    {"source": "0", "target": "876", "relation_desc": "无效文章"},
                    {
                        "source": 0,
                        "target": 1,
                        "relation_desc": "绿色空间",
                        "relation_type": "extends",
                        "weight": 1.4,
                    },
                    {"source": 0, "target": 1, "relation_desc": "重复"},
                    {"target": "0", "relation_desc": "自己"},
                ],
            }
        )
        self.call("job", id=aid, action="ai")
        self.assertTrue(self.step())
        a = self.get(aid)
        self.assertEqual(a["key_points"], ["甲", "乙"])
        self.assertEqual(a["title"], "我写的标题")
        self.assertEqual(a["summary"], "核心信息")
        self.assertEqual(a["clean_content"], "今日随笔")
        self.assertEqual(a["ai_status"], "done")
        self.assertEqual(len(self.call("snapshot")["edges"]), 1)
        edge = self.call("snapshot")["edges"][0]
        self.assertEqual(edge["origin"], "ai")
        self.assertEqual(edge["target"], other)
        self.assertLessEqual(edge["weight"], 1)
        log = db.dumps(self.device.calls)
        for private in (aid, other, "不要上传的想法", "这也是私密想法"):
            self.assertNotIn(private, log)
        self.assertEqual(self.device.calls[-1][-1], [])

    def test_failed_ai_preserves_the_source_and_old_summary(self):
        aid = self.save(clean_content="不可丢失的正文")
        with self.assertRaises(ValueError):
            self.call("job", id=aid, action="ai")
        self.device.configured = True
        for reply in (
            '{"summary":"原有摘要"}',
            "非结构化回复",
            {"error": "配置错误"},
            '{"title":"没有摘要"}',
        ):
            self.device.reply = reply
            self.call("job", id=aid, action="ai")
            self.step()
            a = self.get(aid)
            self.assertEqual(a["clean_content"], "不可丢失的正文")
            self.assertEqual(a["summary"], "原有摘要")
        self.assertEqual(a["ai_status"], "failed")
        self.assertTrue(a["ai_error"])
        self.call("update", id=aid, data={"clean_content": "重要的新内容"})
        self.assertEqual(self.get(aid)["summary"], "")

    def test_vision_requires_confirmation(self):
        self.device.configured = True
        self.device.auto = True
        files = [self.device.image("https://media.example.org/" + str(i), "") for i in range(6)]
        aid = self.save(images=files)
        self.assertFalse(self.step())
        with self.assertRaises(ValueError):
            self.call("job", id=aid, action="ai")
        self.device.reply = '{"summary":"图片摘要","image_text":"截图中的正文"}'
        self.call("job", id=aid, action="ai", vision=True)
        self.step()
        self.assertIn("截图中的正文", self.get(aid)["clean_content"])
        self.assertEqual(self.device.calls[-1][-1], files[:4])

    def test_no_auto_ai_in_offline_mode_or_for_preview(self):
        self.device.configured = True
        self.device.auto = True
        self.device.offline = True
        aid = self.save(clean_content="离线私人随笔")
        self.assertEqual(self.get(aid)["ai_status"], "none")
        with self.assertRaises(ValueError):
            self.call("job", id=aid, action="ai")
        self.device.offline = False
        self.device.pages[XHS] = {"url": XHS, "html": '<meta name="description" content="片段">'}
        aid = self.save(url=XHS)
        self.step()
        self.assertEqual(self.get(aid)["ai_status"], "none")
        self.assertFalse(self.step())
        self.assertFalse(any(m[0] == "chat" for m in self.device.calls))

    def test_loopback_model_does_not_wait_for_connectivity_or_fetch(self):
        d = self.device
        d.configured = d.auto = d.loopback = True
        d.reply = '{"summary":"本机摘要"}'
        link = self.save(url=MP)
        self.assertTrue(main.pending(self.root, d, False))
        self.assertFalse(main.pending(self.root, d, True))
        note = self.save(clean_content="纸上随笔")
        self.assertTrue(main.pending(self.root, d, True))
        d.offline = True
        self.assertFalse(main.pending(self.root, d, True))
        self.assertFalse(main.step(self.root, d, True))
        d.offline = False
        self.assertTrue(main.step(self.root, d, True))
        self.assertEqual(self.get(note)["summary"], "本机摘要")
        self.assertEqual(self.get(link)["fetch_status"], "pending")
        self.assertEqual([c[0] for c in d.calls], ["chat"])
        self.assertFalse(main.step(self.root, d, True))
        d.pages[MP] = {"url": MP, "html": WECHAT_HTML}
        self.assertTrue(main.step(self.root, d, False))
        self.assertFalse(main.pending(self.root, d, False))
        self.assertTrue(main.pending(self.root, d, True))
        self.assertFalse(main.step(self.root, d, False))
        self.assertTrue(main.step(self.root, d, True))
        self.assertEqual(self.get(link)["summary"], "本机摘要")

    def test_remote_model_never_runs_in_unconstrained_worker(self):
        d = self.device
        d.configured = d.auto = True
        aid = self.save(clean_content="外部接口需要联网")
        self.assertFalse(main.pending(self.root, d, True))
        self.assertFalse(main.step(self.root, d, True))
        self.assertFalse(d.calls)
        self.assertEqual(self.get(aid)["ai_status"], "pending")
        self.assertTrue(main.pending(self.root, d, False))

    def test_model_switch_during_review_does_not_cache_stale_text(self):
        self.device.configured = True
        self.save(clean_content="回顾自己的摄影记录")
        self.device.reply = "过期的回顾"
        self.device.chat_callback = lambda: setattr(self.device, "revision", 1)
        with self.assertRaisesRegex(ValueError, "模型设置已变化"):
            self.call("review", days=7, ai=True)
        self.assertIsNone(self.call("review", days=7)["saved"])

    def test_model_settings_clear_invalidates_in_flight_reply(self):
        self.device.configured = True
        self.device.auto = True
        aid = self.save(clean_content="日记")
        self.assertEqual(self.get(aid)["ai_status"], "pending")
        self.device.reply = '{"summary":"不应保存的过期结果"}'
        self.device.chat_callback = lambda: main.reset_requests(self.root)
        self.step()
        self.assertEqual(self.get(aid)["ai_status"], "none")
        self.assertEqual(self.get(aid)["summary"], "")

    def test_local_report_and_cached_ai_report(self):
        a = self.save(title="晨跑", clean_content="运动记录", manual_tags=["运动"])
        b = self.save(title="慢跑", clean_content="第二次运动", manual_tags=["运动"])
        self.call("update", id=b, data={"status": "completed"})
        report = self.call("review", days=7)
        self.assertEqual(report["article_count"], 2)
        self.assertEqual(report["read_count"], 1)
        self.assertEqual(report["link_count"], 1)
        self.assertEqual(report["topics"][0]["count"], 2)
        self.assertEqual(report["active_days"], 1)
        self.assertNotIn("sample", report)
        self.assertIsNone(report["saved"])
        self.assertFalse(self.device.calls)
        self.device.configured = True
        self.device.reply = "最近关注运动 [[1]] [[2]] [[66]]"
        enriched = self.call("review", days=7, ai=True)
        self.assertNotIn("[[66]]", enriched["saved"]["text"])
        self.assertIn("[[1]]", enriched["saved"]["text"])
        self.device.offline = True
        self.assertEqual(self.call("review", days=7)["saved"], enriched["saved"])
        with self.assertRaises(ValueError):
            self.call("review", days=7, ai=True)
        self.call("delete", id=a)
        self.assertIsNone(self.call("review", days=7)["saved"])

    def test_local_date_rollover_and_equal_previous_window(self):
        today = date(2026, 12, 22)
        ids = [self.save(title="收藏" + str(n), manual_tags=["共同主题"]) for n in range(6)]
        with db.connect(self.root, True) as c:
            for aid, day in zip(ids, [0, 6, 7, 13, 14, -1]):
                # 16:01 UTC of the previous date is the following day in Shanghai.
                created = datetime(2026, 12, 21, 16, 1, tzinfo=timezone.utc) - timedelta(days=day)
                c.execute("UPDATE articles SET created_at=? WHERE id=?", (created.isoformat(), aid))
            r = review_service.snapshot(db.catalog(c), [], 7, 480, today)
        self.assertEqual(r["start"], "2026-12-16")
        self.assertEqual(r["end"], "2026-12-22")
        self.assertEqual(r["ids"], ids[:2])
        self.assertEqual(r["previous_count"], 2)
        self.assertEqual(r["topics"][0]["previous"], 2)
        self.assertEqual([d["count"] for d in r["days"]], [1, 0, 0, 0, 0, 0, 1])
        with self.assertRaises(ValueError):
            self.call("review", days=0)

    def test_ai_review_sample_bounded(self):
        for i in range(36):
            self.save(title="研究摘录 " + str(i))
        self.device.configured = True
        self.device.reply = "最近关注研究 [[1]]"
        r = self.call("review", days=90, ai=True)
        self.assertEqual(r["article_count"], 36)
        self.assertEqual(r["sample_count"], 30)
        self.assertEqual(len(r["citations"]), 30)
        self.assertEqual(len(r["days"]), 90)

    def test_backup_restores_offline_and_skips_duplicates(self):
        name = self.device.image("https://example.org/image", "")
        aid = self.save(
            title="混合资料",
            url=XHS,
            images=[name],
            clean_content="本地内容",
            reflection="私人记录",
        )
        bid = self.save(title="引用笔记")
        self.call(
            "link", source=aid, target=bid, relation_type="contradicts", relation_desc="观点不同"
        )
        self.call("update", id=bid, data={"status": "archived", "is_favorited": True})
        path = Path(self.root) / "out.zip"
        out = backup.export_bundle(self.root, path)
        self.assertEqual(out, {"articles": 2, "images": 1})
        with ZipFile(path) as z:
            self.assertEqual(set(z.namelist()), {"library.json", "media/" + name})
            raw = json.loads(z.read("library.json"))
            self.assertNotIn("config", raw)
            self.assertNotIn("api_key", raw)
        with tempfile.TemporaryDirectory() as output:
            main.initialize(output)
            self.assertEqual(backup.import_bundle(output, path), {"added": 2, "skipped": 0})
            self.assertEqual(backup.import_bundle(output, path), {"added": 0, "skipped": 2})
            with db.connect(output) as c:
                self.assertEqual(db.get_article(c, aid)["images"], [name])
                self.assertEqual(db.get_article(c, aid)["reflection"], "私人记录")
                self.assertEqual(db.get_article(c, bid)["status"], "archived")
                self.assertTrue(db.get_article(c, bid)["is_favorited"])
                self.assertEqual(db.get_edges(c)[0]["relation_desc"], "观点不同")
                self.assertEqual(len(db.catalog(c)), 2)

    def test_invalid_backup_keeps_existing_data(self):
        aid = self.save(title="应保留")
        filename = Path(self.root) / "bad.zip"
        with ZipFile(filename, "w") as z:
            z.writestr(
                "library.json",
                db.dumps(
                    {
                        "format": backup.FORMAT,
                        "version": 1,
                        "articles": [
                            {"id": "1" * 32, "created_at": db.now(), "title": "临时写入"},
                            {
                                "id": "2" * 32,
                                "created_at": db.now(),
                                "title": "错误媒体",
                                "images": ["../external"],
                            },
                        ],
                        "edges": [],
                    }
                ),
            )
        with self.assertRaises(ValueError):
            backup.import_bundle(self.root, filename)
        self.assertEqual([a["id"] for a in self.call("snapshot")["items"]], [aid])

    def test_shared_images_deleted_only_after_last_reference(self):
        name = self.device.image("https://example.org/1", "")
        file = Path(self.root) / "media" / name
        a, b = [self.save(images=[name]) for _ in range(2)]
        self.call("delete", id=a)
        self.assertTrue(file.exists())
        self.call("delete", id=b)
        self.assertFalse(file.exists())


if __name__ == "__main__":
    unittest.main()
