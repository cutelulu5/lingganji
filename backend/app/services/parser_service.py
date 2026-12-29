"""Trove AI parser adapted for Android. Pure extraction, no browser or proxy."""

import json
import re
from typing import Dict, Optional
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

from bs4 import BeautifulSoup
from markdownify import MarkdownConverter

# Match http(s) URL up to whitespace or common Chinese punctuation.
# Used to extract the actual link from share text (抖音/头条 share blobs etc.).
_URL_RE = re.compile(
    r"""https?://[^\s"'<>{}|\\^\x60，。、；：！？【】（）《》“”「」‘’]+""",
    re.IGNORECASE,
)


def extract_url_from_text(text: str) -> Optional[str]:
    """Pull the first http(s):// URL out of a possibly-noisy share string."""
    if not text:
        return None
    m = _URL_RE.search(text)
    if not m:
        return None
    # Strip trailing punctuation that often clings to URLs in share blobs.
    url = m.group(0).rstrip(".,;:!?)]")
    if re.match(
        r"^https?://(?:[\w-]+\.)*(?:xiaohongshu\.com|xhslink\.com|weixin\.qq\.com|douyin\.com|b23\.tv)/",
        url,
        re.I,
    ):
        url = re.sub(r"[\u3400-\u9fff].*$", "", url)
    return url


class ParserService:
    """Extract and clean article content from various platforms."""

    PLATFORM_DETECT = {
        "weixin.qq.com": "wechat",
        "zhihu.com": "zhihu",
        "rednote.com": "xhs",
        "mp.weixin.qq.com": "wechat",
        "toutiao.com": "toutiao",
        "jianshu.com": "jianshu",
        "csdn.net": "csdn",
        "medium.com": "medium",
        "juejin.cn": "juejin",
        "sspai.com": "sspai",
        "36kr.com": "36kr",
        "weibo.com": "weibo",
        "bilibili.com": "bilibili",
        "b23.tv": "bilibili",  # bilibili 短链
        "douban.com": "douban",
        "douyin.com": "douyin",
        "iesdouyin.com": "douyin",  # 抖音分享口令短链域
        "xiaohongshu.com": "xhs",  # 小红书
        "xhslink.com": "xhs",  # 小红书短链
        "x.com": "x",
        "twitter.com": "x",
        "youtube.com": "youtube",
        "youtu.be": "youtube",
        "github.com": "github",
    }

    def detect_platform(self, url: str) -> str:
        host = (urlsplit(url).hostname or "").lower().rstrip(".")
        for domain, platform in self.PLATFORM_DETECT.items():
            if host == domain or host.endswith("." + domain):
                return platform
        return "other"

    def _extract_og_metadata(self, soup: BeautifulSoup) -> Dict:
        """Extract OpenGraph and other meta tag metadata."""
        meta = {}
        for og_tag in soup.find_all("meta"):
            prop = og_tag.get("property", "") or og_tag.get("name", "")
            content = og_tag.get("content", "")
            if not content:
                continue

            if prop == "og:title":
                meta["title"] = content
            elif prop == "og:description" or prop == "description":
                if "description" not in meta:
                    meta["description"] = content
            elif prop == "og:image":
                meta["image"] = content
            elif prop == "og:site_name":
                meta["site_name"] = content
            elif prop == "author" or prop == "og:article:author":
                meta["author"] = content
            elif prop == "article:published_time":
                meta["published_time"] = content
        return meta

    def _extract_content(self, soup: BeautifulSoup, platform: str, og_meta: Dict) -> str:
        """Extract main content based on platform-specific selectors."""
        content_html = ""

        # 公众号/视频号(channels.weixin.qq.com → 'wechat')正文容器
        if platform == "wechat":
            article = soup.find("div", id="js_content") or soup.find(
                "div", class_="rich_media_content"
            )
            if article:
                content_html = str(article)

        # Multiple <article> elements often represent related-post cards. Score
        # editorial blocks by paragraph coverage and penalize link-heavy lists.
        # The candidate cap also bounds work for pages with thousands of nodes.
        if not content_html:
            candidates = []
            unique = set()

            def consider(node, bonus):
                if node and id(node) not in unique:
                    candidates.append((node, bonus))
                    unique.add(id(node))

            for node in soup.select(
                '[itemprop="articleBody"], .article-content, .post-content, '
                ".entry-content, .article-body, .content__article-body, "
                "#article_content, #content_views, .rich-text, .RichText, "
                ".markdown-body, .post-body, .article-detail, .Article-content, "
                "#readme article, #article-body",
                limit=10,
            ):
                consider(node, 1.22)
            for node in soup.select('main, [role="main"], #content', limit=5):
                consider(node, 1.0)
            for node in soup.find_all("article", limit=12):
                consider(node, 1.12)
            # Include the parents of long paragraphs for sites using custom divs.
            ranked = sorted(
                (
                    (len(p.get_text(strip=True)), i, p)
                    for i, p in enumerate(soup.find_all("p", limit=850))
                ),
                key=lambda row: -row[0],
            )
            for size, _, p in ranked[:6]:
                if size < 26:
                    break
                for parent in list(p.parents)[:3]:
                    if parent.name in ("body", "html", "[document]"):
                        break
                    if parent.name in ("section", "div", "main", "article"):
                        consider(parent, 1.04)

            def score(candidate):
                node, bonus = candidate
                length = len(_visible(node))
                paragraphs = node.find_all("p", limit=900)
                prose = sum(len(_visible(p)) for p in paragraphs)
                linked = sum(len(_visible(a)) for a in node.find_all("a", limit=1300))
                density = min(1.0, linked / max(1, length))
                useful = max(0, length - linked)
                value = (0.32 * useful + prose + min(len(paragraphs), 80) * 9) * (
                    (1 - density) ** 1.6
                )
                # At similar coverage, prefer the more tightly scoped parent.
                return value * bonus / (1 + 0.18 * max(0, length - prose) / max(1, prose + 100))

            if candidates:
                best = max(candidates, key=score)
                if score(best) > 12:
                    content_html = str(best[0])

        # Final fallback: whole body
        if not content_html:
            body = soup.find("body")
            content_html = str(body) if body else str(soup)
        return content_html

    def _extract_title(self, soup: BeautifulSoup, platform: str) -> str:
        """Extract article title."""
        h1 = soup.find("h1")
        if h1 and h1.get_text(strip=True):
            return h1.get_text(strip=True)
        title_tag = soup.find("title")
        if title_tag:
            return title_tag.get_text(strip=True)
        return "Untitled"

    def _extract_author(self, soup: BeautifulSoup, platform: str) -> str:
        """Extract article author."""
        for selector in [
            {"name": "a", "attrs": {"class": "author"}},
            {"name": "span", "attrs": {"class": "author"}},
            {"name": "div", "attrs": {"class": "author"}},
        ]:
            tag = soup.find(selector["name"], selector["attrs"])
            if tag and tag.get_text(strip=True):
                return tag.get_text(strip=True)
        return ""

    def _extract_cover(self, soup: BeautifulSoup, platform: str) -> str:
        """Extract cover image."""
        og_img = soup.find("meta", property="og:image")
        if og_img:
            return og_img.get("content", "")
        return ""

    def count_words(self, text: str) -> int:
        """Count words/characters in text."""
        chinese_chars = len(re.findall(r"[\u4e00-\u9fff]", text))
        english_words = len(re.findall(r"[a-zA-Z]+", text))
        return chinese_chars + english_words

    def estimate_reading_time(self, word_count: int) -> int:
        """Estimate reading time in minutes."""
        return max(1, round(word_count / 300))


# ============================================================
#  Xiaohongshu (小红书) helpers
# ============================================================

_XHS_NOTE_PATH = re.compile(r"/(?:explore|discovery/item)/([a-zA-Z0-9_-]+)")
_XHS_STATE = re.compile(
    r"window\.(__(?:SETUP_SERVER_STATE|INITIAL_SSR_STATE|INITIAL_STATE)__)\s*=\s*(?=\{)"
)
# JS may contain the bare token undefined. Quoted text, including escapes, is data.
_XHS_TOKEN = re.compile(r'"[^"\\]*(?:\\.[^"\\]*)*"|\bundefined\b')


def _read_state(script, offset):
    """Read one inline object without executing JavaScript or consuming later scripts."""
    try:
        return json.JSONDecoder().raw_decode(script, offset)[0]
    except RecursionError:
        return None
    except ValueError:
        blob = script[offset:].strip().rstrip(";")
    if "undefined" in blob:
        blob = _XHS_TOKEN.sub(lambda m: "null" if m[0] == "undefined" else m[0], blob)
        try:
            return json.JSONDecoder().raw_decode(blob)[0]
        except (ValueError, RecursionError):
            pass
    try:
        from json_repair import repair_json

        return repair_json(blob, return_objects=True)
    except (ValueError, TypeError, IndexError, RecursionError, KeyError):
        return None


def _nested(obj, *keys):
    for key in keys:
        if not isinstance(obj, dict):
            return None
        obj = obj.get(key)
    return obj


def _items(value):
    return value if isinstance(value, list) else []


def _xhs_candidates(state, target):
    # Mobile share pages may have both a launcher state and a separate page store.
    # Only follow note-specific paths. The same payload also contains comments,
    # profiles and recommendations, all of which can have their own titles/images.
    yield _nested(state, "LAUNCHER_SSR_STORE_PAGE_DATA", "noteData")
    yield _nested(state, "noteData", "data", "noteData")
    for key in ("note", "noteData"):
        root = _nested(state, key)
        if not isinstance(root, dict):
            continue
        entries = root.get("noteDetailMap") or root.get("note_detail_map")
        if isinstance(entries, dict):
            selected = target or root.get("firstNoteId") or root.get("first_note_id")
            if not selected and len(entries) == 1:
                selected = next(iter(entries))
            entry = entries.get(selected) if isinstance(selected, str) else None
            if isinstance(entry, dict):
                yield entry.get("note") or entry.get("noteData") or entry
        yield root


def _extract_xhs_state(soup, url):
    match = _XHS_NOTE_PATH.search(urlsplit(url).path)
    target = match[1] if match else None
    sources = []
    for tag in soup.find_all("script"):
        script = tag.string or ""
        for assignment in _XHS_STATE.finditer(script):
            sources.append((assignment[1], script, assignment.end()))
    # Prefer the page-specific JSON. Older pages use a JavaScript initial state.
    sources.sort(key=lambda row: row[0] != "__SETUP_SERVER_STATE__")
    fallback = {}
    for _, script, offset in sources:
        state = _read_state(script, offset)
        for note in _xhs_candidates(state, target):
            if not isinstance(note, dict):
                continue
            note_id = note.get("noteId") or note.get("note_id")
            if target and note_id and note_id != target:
                continue
            if _string(note.get("desc")):
                return note
            if (
                note.get("imageList")
                or note.get("images_list")
                or (not fallback and note.get("title"))
            ):
                fallback = note
    return fallback


# The original URL is retained for opening. Drop known tracking fields ONLY
# from the separate deduplication key, never from the network request.
TRACKING = {
    "fbclid",
    "gclid",
    "spm",
    "share_id",
    "share_from_user_hidden",
    "share_token",
    "xsec_token",
    "xsec_source",
    "share_source",
    "sharer_shareinfo",
}
BLOCKED = (
    "环境异常",
    "完成验证后",
    "验证后继续访问",
    "访问过于频繁",
    "该内容已被发布者删除",
    "此内容因违规无法查看",
    "内容已被删除",
    "笔记已删除",
    "请先登录",
    "请完成安全验证",
    "请完成验证",
    "访问受限",
    "captcha required",
    "登录后查看",
    "安全验证中",
)
parser_service = ParserService()


def safe_url(value):
    if not value:
        return ""
    if not isinstance(value, str) or len(value) > 8192 or re.search(r"[\s\x00-\x1f\\]", value):
        raise ValueError("请检查链接是否完整")
    try:
        u = urlsplit(value)
        _ = u.port
        if u.scheme not in ("http", "https") or not u.hostname or u.username is not None:
            raise ValueError
    except ValueError:
        raise ValueError("仅支持有效的 HTTP 或 HTTPS 网页链接") from None
    return value


def canonical(url):
    if not url:
        return None
    u = urlsplit(safe_url(url))
    platform = parser_service.detect_platform(url)
    fields = parse_qsl(u.query, keep_blank_values=True)
    if platform == "xhs":
        m = _XHS_NOTE_PATH.search(u.path)
        if m:
            return "xhs:" + m[1]
    if platform == "wechat":
        params = dict(fields)
        if all(params.get(k) for k in ("__biz", "mid", "idx")):
            return "mp:" + urlencode([(k, params[k]) for k in ("__biz", "mid", "idx")])
        if u.path.startswith("/s/") and len(u.path) > 5:
            return "mp:" + u.path.rstrip("/")
    keep = sorted(
        (k, v) for k, v in fields if k.lower() not in TRACKING and not k.lower().startswith("utm_")
    )
    # Keep hash-router navigation and non-default ports intact.
    fragment = u.fragment if u.fragment.startswith(("/", "!")) else ""
    return urlunsplit((u.scheme, u.netloc.lower(), u.path or "/", urlencode(keep), fragment))


def _string(v):
    return v.strip() if isinstance(v, str) else ""


def _visible(tag):
    return tag.get_text(" ", strip=True) if tag else ""


class _ArticleSoup(BeautifulSoup):
    """Scan the whole bounded response without copying scripts and CSS into the tree."""

    def __init__(self, html, source):
        self.keep_xhs_state = source == "xhs"
        self.remaining_tags = 50_000
        super().__init__(html, "html.parser")

    def handle_starttag(self, *args, **kwargs):
        # A small, tag-dense document can still exhaust the phone's memory or
        # Markdown converter stack. Fail explicitly instead of saving a prefix.
        if self.remaining_tags <= 0 or len(self.tagStack) > 256:
            raise ValueError("网页结构过于复杂，链接已保留，可补充正文或截图")
        self.remaining_tags -= 1
        return super().handle_starttag(*args, **kwargs)

    def handle_data(self, data):
        # Let the tokenizer handle quoted attributes and mixed-case closing tags.
        if self.currentTag.name == "style":
            return
        if self.currentTag.name == "script" and not (
            self.keep_xhs_state and _XHS_STATE.search(data)
        ):
            return
        super().handle_data(data)


def _image_src(img):
    return (
        img.get("data-src")
        or img.get("data-original")
        or img.get("data-actualsrc")
        or img.get("data-lazy-src")
        or img.get("data-original-src")
        or img.get("src")
    )


def _image_url(base, value):
    try:
        return safe_url(urljoin(base, value.strip())) if _string(value) else ""
    except ValueError:
        return ""


def _article_images(main, url, source, limit, *, rendered=False, legacy=False):
    """Deduplicate downloads, not the occurrences of a picture in the document."""
    slots, placeholders, backgrounds = {}, [], []

    def add(img):
        link = _image_url(url, _image_src(img))
        if not link or (len(slots) >= limit and link not in slots):
            return
        slot = slots.setdefault(link, len(slots))
        if legacy:
            return
        if img.parent.name == "math":
            img.parent["preview-slot"] = slot
        elif not (rendered and img.has_attr("data-gallery")):
            img["image-slot"] = slot

    for img in main.find_all("img"):
        if str(img.get("width")) in ("0", "1") or img.find_parent(["pre", "code"]):
            continue
        classes = img.get("class", []) if source == "wechat" else []
        # A GIF background can be blank when saved as a still.
        if "__bg_gif" in classes:
            backgrounds.append(img)
        elif "js_img_placeholder" in classes or "wx_img_placeholder" in classes:
            placeholders.append(img)
        elif source != "wechat" or img.get("data-type") != "svg":
            add(img)
    # The old gallery collected decorations after real pictures. Only use them
    # as a fallback now so a repeated placeholder cannot fill the reading page.
    if not slots or legacy:
        for img in placeholders:
            add(img)
    if not slots:
        for img in backgrounds:
            add(img)
    return list(slots)


def _equation_source(node, img):
    for tag in (node, img):
        if tag:
            for attr in ("data-formula", "data-latex", "data-tex"):
                if tex := _string(tag.get(attr)):
                    return tex
    annotation = node.select_one('annotation[encoding="application/x-tex"]')
    if annotation:
        return annotation.get_text(strip=True)
    if node.name == "math" and node.get("alttext"):
        return _string(node.get("alttext"))
    if img:
        alt = _string(img.get("alt"))
        if alt.lower() not in ("图片", "公式", "数学公式", "image", "formula", "equation"):
            return alt
    return ""


def _extract_equations(main, url):
    """Collapse the source and all visual copies into one math node in document order."""
    previews = set()
    count = 0
    for node in main.select(
        "[data-formula], [data-formula-type], [data-latex], [data-tex], "
        ".inline-equation, .block-equation, img.math-formula, img.ztext-math, "
        ".katex-display, .katex, math"
    ):
        # An enclosing equation may already have consumed this node.
        if not node.parent or node.find_parent(["pre", "code", "math"]):
            continue
        classes = node.get("class", [])
        img = node if node.name == "img" else node.find("img")
        tex = _equation_source(node, img)
        block = (
            node.get("data-formula-type") in ("block-equation", "block", "display")
            or node.get("display") == "block"
            or "block-equation" in classes
            or "katex-display" in classes
        )
        for left, right in ((r"\[", r"\]"), (r"\(", r"\)"), ("$$", "$$"), ("$", "$")):
            if tex.startswith(left) and tex.endswith(right) and len(tex) > len(left) + len(right):
                block |= left in (r"\[", "$$")
                tex = tex[len(left) : -len(right)].strip()
                break
        if not tex and not img:
            continue
        # Keep TeX out of markdownify's prose escaping (notably \, _, * and &).
        math = main.new_tag("math", display="block" if block else "inline")
        node.replace_with(math)
        if tex:
            math["alttext"] = tex
            for preview in [node] if node.name == "img" else node.find_all("img"):
                link = _image_url(url, _image_src(preview))
                if link:
                    previews.add(link)
        else:
            # Image-only equations share the existing image limits. Bind the
            # slot to the actual saved JPEG only after the download succeeds.
            math["preview-slot"] = -1
            math.append(img.extract())
        if node is not img or tex:
            node.decompose()
        count += 1
    return count, previews


class _ArticleMarkdown(MarkdownConverter):
    def convert_a(self, el, text, convert_as_inline):
        # A linked thumbnail and caption may share one anchor. Keep the link
        # on the text without nesting the reader's photo button inside it.
        parts = re.split(r"(!\[配图\]\(image:\d{1,2}\))", text)
        for i in range(0, len(parts), 2):
            parts[i] = super().convert_a(el, parts[i], convert_as_inline)
        return "".join(parts)

    def convert_img(self, el, text, convert_as_inline):
        # Never copy a remote URL or arbitrary alt text into the local Markdown.
        slot = el.get("image-slot")
        if not isinstance(slot, int):
            return ""
        value = f"![配图](image:{slot})"
        if convert_as_inline or el.find_parent(["p", "li", "a", "strong", "b", "em", "i"]):
            return value
        return f"\n\n{value}\n\n"

    def convert_math(self, el, text, convert_as_inline):
        block = el.get("display") == "block" and not convert_as_inline
        if isinstance(el.get("preview-slot"), int):
            slot = el["preview-slot"]
            label = "独立公式" if block else "行内公式"
            value = f"![{label}](image:{slot})" if slot >= 0 else "〔公式图片未保存〕"
            return f"\n\n{value}\n\n" if block else value
        tex = el.get("alttext")
        if not tex or el.find_parent(["code", "pre"]):
            return text
        # Double-dollar inline math keeps ordinary prices such as "$5 and $8" literal.
        # remark-math also accepts a longer matching fence if TeX contains two dollars.
        fence = "$" * max(2, 1 + max(map(len, re.findall(r"\$+", tex)), default=0))
        if block:
            return f"\n\n{fence}\n{tex}\n{fence}\n\n"
        if el.find_parent(["th", "td"]):
            # A bare pipe would cause GFM to split the cell before parsing its math.
            tex = tex.replace(r"\|", r"\Vert ").replace("|", r"\vert ")
        if tex.startswith("$") or tex.endswith("$"):
            tex = " " + tex + " "
        space = " " if getattr(el.previous_element, "name", None) == "math" else ""
        return f"{space}{fence}{tex}{fence}"


def parse_document(url, html, *, check_legacy_images=False, rendered=False):
    """Return content and image candidates. A verification screen is never an article."""
    svc = parser_service
    source = svc.detect_platform(url)
    soup = _ArticleSoup(html, source)
    if rendered and soup.find(["input", "form", "script", "textarea", "iframe"]):
        raise ValueError("网页尚未就绪，请先完成验证并打开原文")
    meta = svc._extract_og_metadata(soup)
    title = meta.get("title") or svc._extract_title(soup, source)
    author = meta.get("author") or svc._extract_author(soup, source)
    if title == "Untitled":
        title = ""
    if source == "xhs" and not rendered:
        if title in (
            "小红书",
            "小红书 - 你的生活指南",
            "小红书 - 你的生活兴趣社区",
            "访问频次异常",
        ):
            title = ""
        if _string(meta.get("description")).startswith(
            (
                "在小红书，分享照片和视频",
                "小红书是一个生活方式平台",
                "小红书是年轻人的生活方式平台",
                "小红书，你的生活指南",
            )
        ):
            meta.pop("description", None)
    images, tags = [], []
    image_limit = 12
    content = ""
    legacy_formula_images = []

    def add_image(value):
        if not isinstance(value, str) or not value.strip() or len(images) >= image_limit:
            return False
        link = _image_url(url, value)
        if link and link not in images:
            images.append(link)
        return bool(link)

    if source == "xhs" and not rendered:
        note = _extract_xhs_state(soup, url)
        title = (
            _string(note.get("title"))
            or _visible(
                soup.select_one("#detail-title, .note-view-container .content-container .title")
            )
            or title
        )
        content = _string(note.get("desc"))
        user = note.get("user") or note.get("author")
        author = (
            _string(_nested(user, "nickname"))
            or _string(_nested(user, "nickName"))
            or _visible(soup.select_one(".note-view-container .author-username"))
            or author
        )
        for tag in _items(note.get("tagList")):
            if isinstance(tag, dict) and _string(tag.get("name")):
                tags.append(tag["name"].strip())
        if not tags:
            for tag in soup.select(".author-desc-content .topic-container .topic-item", limit=6):
                topic = _visible(tag).strip("# ")
                if topic:
                    tags.append(topic)
        for img in _items(note.get("imageList") or note.get("images_list")):
            if len(images) >= image_limit:
                break
            if isinstance(img, str):
                add_image(img)
            elif isinstance(img, dict):
                options = [i for i in _items(img.get("infoList")) if isinstance(i, dict)]
                detail = next(
                    (i.get("url") for i in options if i.get("imageScene") == "H5_DTL"), None
                )
                choices = [img.get("urlDefault"), img.get("url"), img.get("url_default"), detail]
                choices.extend(i.get("url") for i in options)
                for choice in choices:
                    if add_image(choice):
                        break
        if not content:
            description = soup.select_one(
                "#detail-desc, .note-content .desc, .note-view-container .author-desc-content"
            )
            if description:
                content = description.get_text("\n", strip=True)
        if not images:
            gallery = soup.select_one(".note-view-container .image-gallery-container")
            if gallery:
                for img in gallery.select(".note-image-box img"):
                    add_image(img.get("data-src") or img.get("src"))
        title = re.sub(r"\s*[-_]\s*小红书.*$", "", title).strip()
        if not images and (content or title or _string(meta.get("description"))):
            for tag in soup.select('meta[property="og:image"]'):
                add_image(tag.get("content"))
        # The gallery already includes the cover. OG often repeats it at a different size.
        meta.pop("image", None)
        plain = content
    else:
        if source == "wechat":
            title = _visible(soup.select_one("#activity-name")) or title
            author = _visible(soup.select_one("#js_name, #profileBt a")) or author
        for tag in soup.select(
            "script, style, nav, footer, iframe, noscript, svg, form, aside, button, .advertisement, .sidebar, .comment, .toolbar, .recommend, #js_pc_qr_code, .related-posts, .related-articles, [role=navigation]"
        ):
            tag.decompose()
        if rendered:
            # The foreground browser has already selected the visible article and
            # its gallery. Re-scoring paragraphs could discard sibling images.
            root = soup.find("article")
            if root is None:
                raise ValueError("未找到正文，请先完成验证并打开原文")
            main = BeautifulSoup(str(root), "html.parser")
        else:
            main = BeautifulSoup(svc._extract_content(soup, source, meta), "html.parser")
        # Only the first eight previews could have been collected before 1.0.3.
        previous = _article_images(main, url, source, 8, legacy=True) if check_legacy_images else []
        equations, previews = _extract_equations(main, url)
        images = _article_images(main, url, source, image_limit, rendered=rendered)
        # A social share cover is not a figure in the article. It is often a
        # re-encoded crop of a real figure, with a different URL.
        if images or _image_url(url, meta.get("image")) in previews:
            meta.pop("image", None)
        legacy_formula_images = [
            link for link in previous if link in previews and link not in images
        ]
        for anchor in main.find_all("a"):
            if anchor.find("img") and not _visible(anchor):
                # Image-only links open the saved photo in the reader.
                anchor.unwrap()
                continue
            dest = anchor.get("href", "")
            try:
                resolved = safe_url(urljoin(url, dest)) if dest else ""
            except ValueError:
                resolved = ""
            if resolved:
                anchor["href"] = resolved
            else:
                anchor.unwrap()
        for h in main.find_all("h1"):
            if _visible(h) == title:
                h.decompose()
        content = _ArticleMarkdown(heading_style="ATX", bullets="-").convert_soup(main).strip()
        content = re.sub(r"\n\s*\n(?:\s*\n)+", "\n\n", content)
        plain = _visible(main)
        if (len(plain) < (1 if rendered or images else 18) and not equations) or (
            source == "wechat" and not soup.select_one("#js_content, .rich_media_content, article")
        ):
            content = ""
    add_image(meta.get("image"))
    # Links and picture placeholders must not push a short verification page
    # past the challenge detection threshold.
    marker = (title + " " + (plain[:140] if len(plain) < 500 else "")).lower()
    if rendered:
        if len(content) > 240000:
            raise ValueError("正文超过 24 万字，请分段复制保存")
        if not content or any(
            hint in marker
            for hint in (
                "安全验证",
                "请完成验证",
                "请登录后",
                "验证后继续",
                "just a moment...",
                "403 forbidden",
            )
        ):
            raise ValueError("还没读到正文，请完成验证并展开全文后再保存")
    if source == "wechat" and not soup.select_one("#js_content, .rich_media_content, article"):
        if "wappoc_appmsgcaptcha" in html or any(
            word in marker for word in ("环境异常", "完成验证", "安全验证", "验证后继续访问")
        ):
            raise ValueError("微信要求安全验证，链接已保留，可在微信打开后补充正文或截图")
    if any(item in marker for item in BLOCKED):
        raise ValueError("原平台要求验证或文章不可用，已保留链接，可补充正文或图片")
    description = _string(meta.get("description"))
    if any(item in description.lower() for item in BLOCKED):
        description = ""
    partial = not bool(content)
    if partial and not description and not images and not title:
        if source == "xhs":
            raise ValueError("小红书没有提供公开笔记内容，链接已保存，可补充正文或截图")
        raise ValueError("没能读取公开正文，链接已保存")
    return {
        "source_platform": source,
        "title": title[:260].strip(),
        "author": author[:90].strip(),
        "content": (content or description)[:240000].strip(),
        "images": images,
        "legacy_formula_images": legacy_formula_images,
        "tags": tags[:6],
        "fetch_status": "partial" if partial else "completed",
        "fetch_error": "仅取得网页预览，可补充正文或图片" if partial else "",
    }
