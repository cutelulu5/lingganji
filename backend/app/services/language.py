"""Bounded local Chinese keyword extraction and sentence selection.

The compressed noun frequencies are derived from jieba 0.42.1, MIT license.
No executable model, network access or per-user corpus is needed.
"""

import gzip
import math
import re
from collections import Counter
from functools import lru_cache
from importlib.resources import files

BOILERPLATE = re.compile(
    r"注意事项|注意问题|不容错过|欢迎关注|长按识别|转载自|点击阅读|扫码关注|点击上方|"
    r"点击下方|阅读原文|原文链接|微信公众号|作者介绍|上一篇|下一篇|推荐阅读|相关阅读|长按二维码|"
    r"小红书笔记|转发给朋友|收藏起来|分享给朋友|每天分享|全文完|本文首发|特别声明|所有权利|"
    r"图片来源|文章来源|图片来自|图片文字|本文作者|点击查看|打开小红书|未经许可|转载请注明|"
    r"未经授权|免责声明|版权声明|参考资料|查看更多|扫码加入|更多内容|点赞收藏"
)
COMMON = set(
    """问题 方法 方面 事情 情况 文章 大家 读者 作者 编辑 心得 记录 生活 故事 笔记 随笔 日记 链接 标题 图片 原文 内容 文字 平台 方式 模式 结果 时候 时间 原因 需要 自己 用户 价值 先生 同学 朋友 世界 年轻人 今天 明天 昨天 现在 时间 角度 来源 作品 过程 事情 一生 人们 人生 这里 大量 地方 影响 部分 建议 资料 推荐 版权 大事 注意 事项 读完 观点 个人 认识 经验 完整 示例 中国 主题 关系 文章 需求 内容 最新 其他 方向 细节 作用 技巧 计划 事情 机会 知识 时代 开始 未来 重点 发现 看法 感觉 特点 关键 分享 大众 重点 内容 新手 干货 页面 说明 信息 办法 结论 方式 工作 准备 目标 信息 能力 喜欢 事情 东西 文字 方面 场景 形式 效果 概念 可能 说明 理由 启示 基础 联系 关注 主体 记录 道理 人员 意思 其中 这次 目的 任何 意义 好处 选择 结束 活动 相关 部分 个人 习惯 记下 写下 留下 想法 收藏 本文 回顾 小编""".split()
)
HAN = re.compile(r"[\u4e00-\u9fff]{2,}")


@lru_cache(maxsize=1)
def vocabulary():
    words = {}
    with files("app").joinpath("words.tsv.gz").open("rb") as raw:
        with gzip.open(raw, "rt", encoding="utf-8") as stream:
            for line in stream:
                term, rarity = line.rstrip().split("\t")
                words[term] = int(rarity)
    # These common compounds prevent false matches across word boundaries
    # (e.g. “单管” from “清单管理”) in short, title-only shares.
    for term in (
        "清单管理",
        "日程管理",
        "时间管理",
        "任务管理",
        "卡片盒笔记",
        "微信读书",
        "字节跳动",
    ):
        words.setdefault(term, 72)
    return words


def nouns(text):
    """Longest match. Each span contributes at most one word, never overlapping fragments."""
    table = vocabulary()
    for run in HAN.findall(BOILERPLATE.sub(" ", text)):
        start = 0
        while start < len(run) - 1:
            for end in range(min(len(run), start + 7), start + 1, -1):
                token = run[start:end]
                if token in table:
                    if token not in COMMON and not (len(token) == 2 and token[0] in "我你他她它您咱"):
                        yield token
                    start = end
                    break
            else:
                start += 1


def important_terms(title, body):
    heading = Counter(nouns(title[:260]))
    terms = Counter(nouns(body[:5000]))
    table = vocabulary()
    scored = []
    for word, count in (heading + terms).items():
        in_title = word in heading
        if not in_title and terms[word] < 3:
            continue
        if len(word) == 2 and count < 2:
            continue
        weight = (2.0 * in_title + math.log2(1 + min(12, count))) * min(table[word], 94)
        scored.append((weight, word))
    return [word for _, word in sorted(scored, key=lambda x: -x[0])[:6]]


def highlights(plain, tags):
    """Select verbatim representative sentences. Never synthesize new claims."""
    text = plain[:14000]
    if len(text) < 175:
        return []
    pool = []
    frequencies = Counter()
    for i, raw in enumerate(re.findall(r"[^。！？!?]+[。！？!?]+", text)):
        s = raw.strip()
        if not 16 <= len(s) <= 155 or BOILERPLATE.search(s):
            continue
        words = set(nouns(s))
        words.update(t for t in tags if t in s)
        if not words:
            continue
        frequencies.update(words)
        pool.append((i, s, words))
        if len(pool) >= 100:
            break
    scored = []
    for i, s, words in pool:
        signal = sum(math.sqrt(min(8, frequencies[w])) + (1.5 if w in tags else 0) for w in words)
        scored.append((signal / math.sqrt(16 + len(s)) * (1.2 if i == 0 else 1), i, s, words))
    chosen = []
    for _, i, s, terms in sorted(scored, reverse=True):
        if any(
            s == row or len(terms & before) / len(terms | before) > 0.65
            for it, row, before in chosen
        ):
            continue
        chosen.append((i, s, terms))
        if len(chosen) >= (3 if len(text) >= 560 else 2):
            break
    return (
        [s for _, s, _ in sorted(chosen)]
        if sum(len(s) for _, s, _ in chosen) < len(text) * 0.65
        else []
    )
