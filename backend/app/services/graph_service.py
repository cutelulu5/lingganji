"""Trove graph service, Android edition. Local evidence before model suggestions."""

import math
import re
from collections import Counter
from functools import lru_cache

from app.services.language import BOILERPLATE, important_terms, nouns

RELATIONS = {
    "related": "相关",
    "prerequisite": "前置知识",
    "extends": "延伸阅读",
    "contradicts": "观点对立",
}
# A starter vocabulary complements arbitrary user tags, hashtags, English terms
# and repeated Chinese phrases. It never supplies content or fabricates a claim.
TOPICS = {
    "人工智能": "人工智能|AI|大模型|生成式|chatgpt|deepseek|claude|智能体|机器学习|语言模型|LLM|GPT",
    "知识管理": "知识管理|第二大脑|知识库|知识图谱|卡片笔记|双链笔记|笔记法|阅读笔记|整理笔记|笔记整理|Obsidian",
    "编程开发": "编程|程序员|软件开发|开源|代码|数据库|架构设计|前端|后端|Android|Python|JavaScript",
    "产品设计": "产品设计|交互设计|产品经理|用户体验|原型设计|可用性|产品开发",
    "视觉设计": "平面设计|设计系统|字体设计|插画|排版|色彩搭配|配色|视觉设计",
    "学习方法": "学习方法|学习效率|记忆法|费曼学习|主动回忆|复习|背单词|记忆曲线|自学|间隔重复",
    "阅读": "读书|阅读|书单|书评|文学|小说|精读|读后感|一本书|几本书|这本书|书摘|读过的书",
    "写作": "写作|创作|文案|叙事|投稿|作者手记",
    "摄影": "摄影|拍摄|相机|镜头|拍照|曝光|长焦|构图|胶片|调色",
    "旅行": "旅行|旅游|旅途|游记|自驾|出游|度假|攻略|民宿",
    "户外": "徒步|露营|户外|登山|骑行|爬山|山径|野营",
    "效率": "高效|效率|时间管理|专注|规划时间|清单管理|任务管理|日程管理|待办|番茄钟|习惯养成|工作流",
    "职场": "求职|职场|面试|升职|职业|简历|跳槽|汇报",
    "商业": "经营|商业|创业|企业管理|营销|品牌策略|增长策略|运营",
    "沟通": "沟通|表达能力|谈判|倾听|人际关系|对话技巧",
    "心理": "情绪|心理|焦虑|自我认知|内耗|松弛感|压力管理|冥想|自我成长",
    "运动": "运动|健身|体能|长跑|跑步|马拉松|游泳|力量训练|瑜伽|慢跑|配速",
    "健康": "健康|营养|睡眠|饮食|作息|减脂|减重|失眠|养生|蛋白质",
    "理财": "理财|财务|股票|基金投资|投资|储蓄|存款|资产配置",
    "美食": "烘焙|菜谱|食谱|美食|下厨|料理|咖啡|甜品|早餐|做饭|烹饪",
    "家居": "居家|家居|装修|改造|收纳|室内设计|阳台|绿植|园艺",
    "亲子": "育儿|亲子|儿童|孩子|宝宝|家庭教育",
    "艺术": "艺术|绘画|美术|展览|美术馆|画展|博物馆|建筑",
    "音乐": "音乐|钢琴|吉他|爵士|古典乐|演奏|乐队",
    "影视": "电影|影视|导演|演员|影评|纪录片|电视剧",
    "城市": "城市|街区|街道|城市漫步|街巷|社区|citywalk",
    "自然": "自然观察|植物|森林|鸟类|观鸟|生态|海洋|地理|山川",
    "科学": "科学|物理|生物学|天文|化学|数学|实验室|科研",
    "历史": "历史|考古|古代|文明史|朝代|史料",
}
TERMS = {
    key: re.compile(
        "|".join(
            r"(?<![a-z])" + re.escape(s) + r"(?![a-z])" if s.isascii() else re.escape(s)
            for s in words.split("|")
        ),
        re.I,
    )
    for key, words in TOPICS.items()
}
LATIN_SKIP = set(
    "the and for that not with but how are this your is it on in no to my being he she their get have has as by at of does those them be been they do our from about us me or an its were some what who why when where after before will need new all more web browser instead well make may people page you there which then so also too using into can like example test read learn download follow subscribe online home blog link author one many should data copyright your use you from have can what http https www com read more html article about was will our into one has out net its his her".split()
)


def normalize_tags(items, limit=12):
    tags, seen = [], set()
    for raw in items or []:
        if not isinstance(raw, str):
            continue
        word = re.sub(r"\s+", " ", raw).strip(" \n#＃,，、")[:28]
        if word and word.casefold() not in seen:
            tags.append(word)
            seen.add(word.casefold())
        if len(tags) >= limit:
            break
    return tags


def _math_excerpt(match):
    # Keep simple numeric results readable. TeX commands are not article topics.
    value = match[1].strip().replace(r"\%", "%")
    return value if re.fullmatch(r"[\d. +/%=-]{1,40}", value) else "〔公式〕"


def without_local_images(content):
    # Catalog excerpts may end in the middle of a filename. Keep local file
    # identifiers out of summaries, topic extraction and model requests.
    return re.sub(r"!\[(配图|行内公式|独立公式)\]\(media/[a-z0-9.]{0,68}(?:\)|\Z)", " ", content)


def text_only(content):
    content = without_local_images(content or "")
    content = re.sub(r"\$\$(.*?)(?:\$\$|\Z)", _math_excerpt, content, flags=re.S)
    content = re.sub(r"!?\[([^\]]{0,300})\]\([^)]{0,1500}\)", r"\1", content)
    content = re.sub(r"https?://[^\s，。]*|[~_*>#\x60]+", "", content)
    return re.sub(r"\s+", " ", content).strip()


def extract_topics(title, content, seed=()):
    plain = BOILERPLATE.sub(" ", text_only(content[:12000]).replace("〔公式〕", " ")[:5000])
    title = BOILERPLATE.sub(" ", text_only(title))
    # Untitled notes and some page exports repeat the heading at the start
    # of the body. A single word there is not two independent occurrences.
    if title and plain.startswith(title):
        plain = plain[len(title) :].lstrip()
    text = title + "\n" + plain
    hashtags = re.findall(r"(?:^|\s)[#＃]([\w\-]{2,18})(?=[\s#＃]|$)", (content or "")[:6000])
    matches = []
    for label, pat in TERMS.items():
        n = len(pat.findall(title)) * 5 + min(5, len(pat.findall(plain)))
        if n:
            matches.append((-n, label))
    labels = list(seed) + hashtags + [k for _, k in sorted(matches)[:4]]
    # Support less common topics without a fixed taxonomy.
    english = Counter(
        w.strip(".-")
        for w in re.findall(r"[A-Za-z][A-Za-z0-9.+-]{1,18}", text)
        if w.strip(".-").lower() not in LATIN_SKIP
    )
    labels += [
        w.strip(".-")
        for w, n in english.most_common(6)
        if not (w.lower() == "ai" and "人工智能" in labels)
        and (
            (len(w) > 2 and n >= 2)
            or (
                w in title
                and (
                    w.isupper() or w.lower() in ("python", "android", "figma", "notion", "obsidian")
                )
            )
        )
    ]
    phrases = re.findall(r"[「《【“](.{2,12}?)[」》】”]", title)
    if phrases:
        labels += phrases[:1]
    # Add article-specific nouns alongside broad themes, even without a model.
    for word in important_terms(title, plain):
        if any(word in label or label in word for label in labels):
            continue
        labels.append(word)
        if len(labels) >= 3:
            break
    return normalize_tags(labels, 5)


@lru_cache(maxsize=1200)
def _get_keywords(text: str):
    """Keep whole words for explanations, never overlapping Han fragments."""
    words = {
        w
        for w in re.findall(r"[a-z][a-z0-9_+.-]{2,}", text.lower())
        if w.strip(".-") not in LATIN_SKIP
    }
    words.update(nouns(text))
    return frozenset(words)


def _terms(a):
    return _get_keywords(a.get("title", "") + " " + text_only(a.get("summary", ""))[:175])


def rank_candidates(article, others):
    tags = {t.casefold(): t for t in article["tags"]}
    words = _terms(article)
    ranked = []
    for b in others:
        if b["id"] == article["id"]:
            continue
        shared = [tags[t.casefold()] for t in b["tags"] if t.casefold() in tags]
        other_words = _terms(b)
        common = words & other_words
        score = len(common) / max(1, math.sqrt(len(words) * len(other_words)))
        reason = ""
        if shared:
            reason = "共同关注「" + "」「".join(shared[:3]) + "」"
        elif len(common) >= 2 and score >= 0.25:
            reason = (
                "都提到了「" + "」「".join(sorted(common, key=lambda w: (-len(w), w))[:2]) + "」"
            )
        elif len(common) == 1 and any(len(w) >= 5 for w in common):
            reason = "都提到了「" + next(iter(common)) + "」"
        weight = min(0.96, 0.2 + 0.34 * len(shared) + score * 0.6)
        ranked.append((round(weight, 4), reason, b))
    return sorted(ranked, key=lambda item: (-item[0], item[2]["id"]))


def derive_edges(article, others):
    return [
        {
            "source": article["id"],
            "target": other["id"],
            "relation_type": "related",
            "relation_desc": reason,
            "origin": "local",
            "weight": weight,
        }
        for weight, reason, other in rank_candidates(article, others)
        if reason
    ][:5]


def graph_rows(articles, edges):
    ids = {a["id"] for a in articles}
    return {
        "nodes": [
            {
                k: a.get(k)
                for k in ("id", "title", "tags", "source_platform", "is_favorited", "created_at")
            }
            for a in articles
        ],
        "edges": [e for e in edges if e["source"] in ids and e["target"] in ids],
    }
