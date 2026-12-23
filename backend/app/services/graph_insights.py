"""Trove AI graph insights, computed in process from a SQLite snapshot."""

from typing import Optional

from app.services import graph_algorithms as ga

MAX_NODES = 200


def compute_insights(nodes: list, edges: list) -> dict:
    """跑全套图算法,返回结构化洞察。空库/极小库优雅返回 empty=True。"""
    nodes = nodes[:MAX_NODES]
    ids = {n["id"] for n in nodes}
    edges = [e for e in edges if e["source"] in ids and e["target"] in ids]

    if len(nodes) < 3 or len(edges) < 1:
        return {
            "empty": True,
            "stats": {
                "articles": len(nodes),
                "edges": len(edges),
                "communities": 0,
                "orphans": len(nodes) if not edges else 0,
            },
            "communities": [],
            "hubs": [],
            "surprising_links": [],
            "gaps": {
                "orphans": [],
                "orphan_count": len(nodes) if not edges else 0,
                "small_topics": [],
            },
        }

    G = ga.build_graph(nodes, edges)
    communities = ga.detect_communities(G)
    nc_map = ga.node_community_map(G, communities)
    hubs = ga.central_hubs(G)
    surprising = ga.surprising_links(G, nc_map)
    gaps = ga.knowledge_gaps(G, communities)

    return {
        "empty": False,
        "stats": {
            "articles": G.number_of_nodes(),
            "edges": G.number_of_edges(),
            "communities": len(communities),
            "orphans": gaps["orphan_count"],
        },
        # members 列表对前端太重,只回 sample_titles + size + label
        "communities": [
            {
                "id": c["id"],
                "label": c["label"],
                "size": c["size"],
                "sample_titles": c["sample_titles"],
            }
            for c in communities
        ],
        "hubs": hubs,
        "surprising_links": surprising,
        "gaps": gaps,
    }


def pick_digest_line(insights: dict) -> Optional[str]:
    """从洞察里挑「最有意思的一条」,渲染成一句话,用于微信复习 digest 追加。

    优先级:跨主题的意外连接 > 任意意外连接 > 知识孤岛提醒 > 枢纽提示。
    """
    if not insights or insights.get("empty"):
        return None

    sl = insights.get("surprising_links") or []
    cross = [s for s in sl if s.get("cross_community")]
    pick = cross[0] if cross else (sl[0] if sl else None)
    if pick:
        a = pick["source"]["title"][:24]
        b = pick["target"]["title"][:24]
        tag = "跨主题" if pick.get("cross_community") else "潜在"
        return f"{tag}关联:《{a}》和《{b}》看似不同,其实高度相关,建议对照看。"

    gaps = insights.get("gaps") or {}
    oc = gaps.get("orphan_count") or 0
    if oc >= 3:
        sample = (gaps.get("orphans") or [{}])[0].get("title", "")[:24]
        return f"你有 {oc} 篇孤岛文章还没和其他内容建立关联(如《{sample}》),可以补点相关阅读。"

    hubs = insights.get("hubs") or []
    if hubs:
        return (
            f"你知识库的核心枢纽是《{hubs[0]['title'][:24]}》,关联了 {hubs[0]['degree']} 篇内容。"
        )
    return None
