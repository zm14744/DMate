"""Bounded shared drawing history, retaining the graph associated with each turn."""
from __future__ import annotations

import json
from chat_limits import MAX_CONTEXT_MESSAGE_CHARS, MAX_HISTORY_CHARS, MAX_HISTORY_MESSAGES

MAX_INPUT_MESSAGES = 256
MAX_INPUT_CHARS = 240_000
_METADATA = {"graph_id", "graph_name", "action"}
_ACTIONS = {"text", "generated", "edited", "guidance", "clarification"}


class DrawingContextError(ValueError):
    def __init__(self, code: str, message: str, *, status: int = 400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def normalize_drawing_history(value, requirement="", selected_graph_id=None):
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
