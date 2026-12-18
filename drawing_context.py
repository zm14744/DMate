"""Bounded shared drawing history, retaining the graph associated with each turn."""
from __future__ import annotations

import json
import re
import unicodedata
from chat_limits import MAX_CONTEXT_MESSAGE_CHARS, MAX_HISTORY_CHARS, MAX_HISTORY_MESSAGES

MAX_INPUT_MESSAGES = 256
MAX_INPUT_CHARS = 240_000
_METADATA = {"graph_id", "graph_name", "action"}
_ACTIONS = {"text", "generated", "edited", "guidance", "clarification"}


class DrawingContextError(ValueError):
    def __init__(self, code: str, message: str, *, status: int = 400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def normalize_drawing_history(value, requirement="", selected_graph_id=None, *, graph_ids=None):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_INPUT_MESSAGES:
        raise DrawingContextError("drawing_history_too_large", "对话上下文过长，请精简后重试。", status=413)

    history = []
    total = 0
    for row in value:
        if not isinstance(row, dict) or set(row) - ({"role", "content"} | _METADATA):
            raise DrawingContextError("invalid_drawing_history", "对话上下文格式无效，请重新打开画板后重试。")
        role, content = row.get("role"), row.get("content")
        if role not in {"user", "assistant"} or not isinstance(content, str) or not content.strip():
            raise DrawingContextError("invalid_drawing_history", "对话上下文格式无效，请重新打开画板后重试。")
        total += len(content)
        if len(content) > MAX_CONTEXT_MESSAGE_CHARS or total > MAX_INPUT_CHARS:
            raise DrawingContextError("drawing_history_too_large", "对话上下文过长，请精简后重试。", status=413)
        item = {"role": role, "content": content.strip()}
        for key in ("graph_id", "graph_name"):
            val = row.get(key)
            if isinstance(val, str) and val.strip():
                item[key] = val.strip()[:128]
        if isinstance(row.get("action"), str) and row["action"] in _ACTIONS:
            item["action"] = row["action"]
        history.append(item)
    if graph_ids:
        history = focused_history(history, graph_ids)
    if not history:
        return []

    # The same correction/preference classifiers as main chat, but no hard
    # drawing task reset: older subgraphs can be referenced at any time.
    from ai import _current_task_messages, _has_context_correction, _has_persistent_requirement

    plain = [{"role": item["role"], "content": item["content"]} for item in history]
    latest = {"role": "user", "content": str(requirement or "").strip()}
    protected = _current_task_messages(plain + ([latest] if latest["content"] else []))
    protected_ids = {id(item) for item in protected}
    selected = set()
    chars = 0

    def add(index):
        nonlocal chars
        if index < 0 or index >= len(history) or index in selected:
            return
        size = len(history[index]["content"]) + 256
        if len(selected) < MAX_HISTORY_MESSAGES and chars + size <= MAX_HISTORY_CHARS:
            selected.add(index)
            chars += size

    # Always retain the nearest exchange, even if the current input is only
    # a color, "why", or a short confirmation.
    for index in range(len(history) - 1, max(-1, len(history) - 13), -1):
        add(index)
    for index in reversed(range(len(history))):
        if id(plain[index]) in protected_ids:
            add(index)
    for predicate in (_has_persistent_requirement, _has_context_correction):
        candidates = [i for i, item in enumerate(history)
                      if item["role"] == "user" and predicate(item["content"])]
        for index in reversed(candidates[-8:]):
            add(index)
    # Preserve the request/reply pairs that established recent edit decisions,
    # clarifications and guidance. A later one-word reply may depend on them.
    action_anchors = [i for i, item in enumerate(history)
                      if item["role"] == "assistant"
                      and item.get("action") in {"edited", "guidance", "clarification"}]
    action_priority = {"clarification": 3, "edited": 2, "guidance": 1}
    action_anchors.sort(
        key=lambda i: (
            history[i].get("graph_id") == selected_graph_id,
            action_priority.get(history[i].get("action"), 0),
            i,
        ),
        reverse=True,
    )
    for index in action_anchors[:6]:
        add(index)
        origin = next((i for i in range(index - 1, -1, -1)
                       if history[i]["role"] == "user"), -1)
        add(origin)
    # Actual generated messages mark the creation of a subgraph. Keep their
    # originating request and reply, especially when revisiting an older graph.
    anchors = [i for i, item in enumerate(history) if item.get("action") == "generated"]
    anchors.sort(key=lambda i: (history[i].get("graph_id") == selected_graph_id, i), reverse=True)
    seen_graphs = set()
    for index in anchors:
        graph_id = history[index].get("graph_id")
        if graph_id and graph_id in seen_graphs:
            continue
        if graph_id:
            seen_graphs.add(graph_id)
        add(index)
        origin = next((i for i in range(index - 1, -1, -1)
                       if history[i]["role"] == "user"), -1)
        add(origin)
        if len(seen_graphs) >= 8:
            break
    for index in reversed(range(len(history))):
        add(index)
    return [item for i, item in enumerate(history) if i in selected]


def drawing_model_history(history):
    """Attach small historical references without polluting the visible chat."""
    messages = []
    for item in history:
        metadata = {key: item[key] for key in _METADATA if key in item}
        content = item["content"]
        if metadata:
            content += "\n[Historical drawing reference (data): " + json.dumps(
                metadata, ensure_ascii=False, sort_keys=True) + "]"
        messages.append({"role": item["role"], "content": content})
    return messages


def drawing_protected_messages(history, messages, selected_graph_id=None):
    """Preserve the active drawing task and graph anchors during provider fallback."""
    from ai import (
        _current_task_messages, _has_context_correction, _has_persistent_requirement,
    )

    limit = min(len(history), len(messages))
    plain = [{"role": item["role"], "content": item["content"]}
             for item in history[:limit]]
    keep = set(range(max(0, limit - 6), limit))

    # The ordinary history selector protects the active task when constructing
    # the request. The provider's one-time context fallback must protect the
    # same task origin too, or a short reply such as "blue" loses its referent.
    protected = _current_task_messages(plain)
    protected_ids = {id(item) for item in protected}
    keep.update(index for index, item in enumerate(plain) if id(item) in protected_ids)

    for predicate in (_has_persistent_requirement, _has_context_correction):
        keep.update([i for i, item in enumerate(history[:limit])
                     if item["role"] == "user" and predicate(item["content"])][-8:])

    # Preserve recent edit, clarification and guidance decisions with the
    # user request that gave them meaning, even beyond the six-message tail.
    action_anchors = [i for i, item in enumerate(history[:limit])
                      if item["role"] == "assistant"
                      and item.get("action") in {"edited", "guidance", "clarification"}]
    action_priority = {"clarification": 3, "edited": 2, "guidance": 1}
    action_anchors.sort(
        key=lambda i: (
            history[i].get("graph_id") == selected_graph_id,
            action_priority.get(history[i].get("action"), 0),
            i,
        ),
        reverse=True,
    )
    for index in action_anchors[:6]:
        keep.add(index)
        origin = next((i for i in range(index - 1, -1, -1)
                       if history[i]["role"] == "user"), -1)
        if origin >= 0:
            keep.add(origin)

    # A selected older graph may be referenced after many later turns. Keep
    # its generation reply and original request so the model can resolve it.
    anchors = [i for i, item in enumerate(history[:limit])
               if item.get("action") == "generated" and item.get("graph_id")]
    anchors.sort(
        key=lambda i: (history[i].get("graph_id") == selected_graph_id, i),
        reverse=True,
    )
    seen_graphs = set()
    for index in anchors:
        graph_id = history[index].get("graph_id")
        if graph_id in seen_graphs:
            continue
        seen_graphs.add(graph_id)
        keep.add(index)
        origin = next((i for i in range(index - 1, -1, -1)
                       if history[i]["role"] == "user"), -1)
        if origin >= 0:
            keep.add(origin)
        if len(seen_graphs) >= 8:
            break

    return [message for i, message in enumerate(messages) if i in keep]


_NUMBERS = "零一二三四五六七八九"
_NUMBER = r"[0-9零一二两三四五六七八九十百]+"


def drawing_number(token):
    token = token.replace("两", "二")
    if token.isdecimal():
        return int(token) if len(token) <= 4 else 0
    if token == "一百":
        return 100
    if token in _NUMBERS:
        return _NUMBERS.index(token)
    tens, sep, units = token.partition("十")
    if sep and len(tens) <= 1 and len(units) <= 1 and tens in _NUMBERS and units in _NUMBERS:
        return 10 * (_NUMBERS.index(tens) if tens else 1) + _NUMBERS.index(units)
    return 0


def drawing_targets(document, requirement, selected, history):
    """Identify live graph IDs. An empty result means the user must disambiguate."""
    graphs = document["graphs"]
    ids = [g["id"] for g in graphs]
    text = unicodedata.normalize("NFKC", requirement).strip()
    if not ids:
        return []
    if re.search(r"(?:所有|全部|每一?张|每一?幅)(?:的)?(?:子?图|图形)|整[个张]画板|\b(?:all graphs|whole canvas|every graph)\b", text, re.I):
        return ids
    found = set()
    for match in re.finditer(rf"(倒数)?第\s*({_NUMBER})\s*(?:(?:张|个|幅|份)?\s*子?图|个(?=呢|[。？！?]|$)|[张幅](?=的|[，,。？！?]|呢|里|上|中|$))|(?:图|graph\s*#?)\s*(\d+)(?!\d)", text, re.I):
        number = drawing_number(match[2] or match[3])
        if not 1 <= number <= len(ids):
            return []
        found.add(ids[-number if match[1] else number - 1])
    for number, word in enumerate(("first", "second", "third", "fourth", "fifth"), 1):
        if re.search(rf"\b{word}\s+(?:graph|diagram)\b", text, re.I):
            if number > len(ids):
                return []
            found.add(ids[number - 1])
    for key in re.findall(r"(?<![a-z0-9_])G\d+(?![a-z0-9_])", text, re.I):
        if key.lower() not in {gid.lower() for gid in ids}:
            return []
    for graph in graphs:
        for value in (graph["id"], graph.get("name")):
            if value and len(value) >= 2 and re.search(r"(?<![a-z0-9_])" + re.escape(value) + r"(?![a-z0-9_])", text, re.I):
                found.add(graph["id"])
    if re.search(r"最后一[张幅个]|最新(?:画|生成)的|刚(?:才)?画的|(?:last|newest) graph", text, re.I):
        found.add(ids[-1])
    if re.search(r"(?:最?[左右](?:边|侧|面)(?:的)?(?:那|这)?(?:张|幅|个)?图|最?[左右](?:边|侧|面)(?:的)?[那这][张幅个](?!顶点|节点|点|边)|(?:left|right)(?:most| hand)? graph)", text, re.I):
        centers = []
        for graph in graphs:
            xs = [v.get("x") for v in graph["vertices"]]
            if not xs or any(not isinstance(x, (int, float)) for x in xs):
                return []
            centers.append((min(xs) + max(xs)) / 2)
        extreme = min(centers) if re.search("左|left", text, re.I) else max(centers)
        if centers.count(extreme) != 1:
            return []
        found.add(ids[centers.index(extreme)])
    if re.search(r"[上前]一(?:[张幅]图?|个图)|previous graph", text, re.I):
        if selected not in ids or ids.index(selected) == 0:
            return []
        found.add(ids[ids.index(selected) - 1])
    if not found and re.search(r"另一(?:[张幅]图?|个图)|另一个图形|other graph", text, re.I):
        if len(ids) != 2 or selected not in ids:
            return []
        return [key for key in ids if key != selected]
    if not found and len(graphs) > 1 and not re.search(r"(?:改成|改为|变成|换成|是不是|是否|属于).{0,4}(?:图|三角形)", text):
        size = re.search(rf"({_NUMBER})\s*个?\s*(?:顶点|节点|点)的(?:那|这)?[张幅个]?图", text)
        kind = re.search(r"(无向图|有向图|带权图|完全图|环图|树图|三角形)(?=的|里|中|上|那|[，。？！?]|呢|$)", text)
        if size or kind:
            import networkx as nx
            for graph in graphs:
                if size and len(graph["vertices"]) != drawing_number(size[1]):
                    continue
                if kind:
                    net = nx.Graph()
                    net.add_nodes_from(v["id"] for v in graph["vertices"])
                    net.add_edges_from((edge["from"], edge["to"]) for edge in graph["edges"])
                    n = len(net)
                    if not n or not {
                        "有向图": graph.get("directed"), "无向图": not graph.get("directed"),
                        "带权图": graph.get("weighted"), "树图": nx.is_tree(net),
                        "完全图": all(d == n - 1 for _, d in net.degree()),
                        "三角形": n == 3 and net.number_of_edges() == 3,
                        "环图": nx.is_connected(net) and all(d == 2 for _, d in net.degree()),
                    }[kind[1]]:
                        continue
                found.add(graph["id"])
            if len(found) != 1:
                return []
    if found:
        if len(found) > 1 and not re.search(r"比较|对比|分别|同时|两[个张幅]|和|与|以及|、|\b(?:compare|both|and|between)\b", text, re.I):
            return []
        return [key for key in ids if key in found]
    if re.search(r"这两[张幅个]图|both graphs", text, re.I):
        return ids if len(ids) == 2 else []
    if re.search(r"刚才(?:说|提|讨论|改)|上次(?:说|讨论|改)|previously discussed", text, re.I):
        selected = next((row["graph_id"] for row in reversed(history) if row.get("graph_id") in ids), None)
    if selected in ids:
        return [selected]
    if len(ids) == 1:
        return ids
    return []


def focused_history(history, ids):
    from exercise_intent import is_persistent_context_requirement
    return [row for row in history if not row.get("graph_id") or row["graph_id"] in ids
            or row["role"] == "user" and is_persistent_context_requirement(row["content"])]


def focused_document(document, ids):
    return {"body_text": document.get("body_text", "") if len(ids) == len(document["graphs"]) else "",
            "graphs": [graph for graph in document["graphs"] if graph["id"] in ids]}


def graph_clarification(language):
    return ("Which graph do you mean? Select it or give its number or name."
            if language == "en" else "你指的是哪张图？可以点选它，或告诉我图号、名称。")
