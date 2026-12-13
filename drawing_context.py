"""Shared context selection for the drawing assistant.

Use the same bounded task, correction, and persistent-preference rules as the
main chat. The browser may send a larger candidate history; this module selects
the messages that actually belong in the model context.
"""
from __future__ import annotations

from chat_limits import MAX_CONTEXT_MESSAGE_CHARS, MAX_HISTORY_CHARS, MAX_HISTORY_MESSAGES


MAX_INPUT_MESSAGES = 256
MAX_INPUT_CHARS = 240_000


class DrawingContextError(ValueError):
    def __init__(self, code: str, message: str, *, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def normalize_drawing_history(value):
    """Validate browser history, then apply the main chat's context selection."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_INPUT_MESSAGES:
        raise DrawingContextError(
            "drawing_history_too_large",
            "对话上下文过长，请继续当前画板或精简历史消息后重试。",
            status=413,
        )

    history = []
    total = 0
    for row in value:
        if not isinstance(row, dict) or set(row) != {"role", "content"}:
            raise DrawingContextError(
                "invalid_drawing_history",
                "对话上下文格式无效，请重新打开画板后重试。",
            )
        role, content = row.get("role"), row.get("content")
        if role not in {"user", "assistant"} or not isinstance(content, str) or not content.strip():
            raise DrawingContextError(
                "invalid_drawing_history",
                "对话上下文格式无效，请重新打开画板后重试。",
            )
        if len(content) > MAX_CONTEXT_MESSAGE_CHARS:
            raise DrawingContextError(
                "drawing_history_too_large",
                "单条历史消息过长，请精简后重试。",
                status=413,
            )
        total += len(content)
        if total > MAX_INPUT_CHARS:
            raise DrawingContextError(
                "drawing_history_too_large",
                "对话上下文过长，请精简历史消息后重试。",
                status=413,
            )
        history.append({"role": role, "content": content.strip()})

    # Import lazily: ai.py owns the canonical main-chat context policy.
    from ai import _trim_messages

    try:
        selected = _trim_messages(history)
    except ValueError as exc:
        raise DrawingContextError(
            "drawing_history_too_large",
            str(exc) or "当前画板的必要上下文超过容量，请精简后重试。",
            status=413,
        ) from exc

    if len(selected) > MAX_HISTORY_MESSAGES or sum(len(item["content"]) for item in selected) > MAX_HISTORY_CHARS:
        raise DrawingContextError(
            "drawing_history_too_large",
            "当前画板的必要上下文超过容量，请精简后重试。",
            status=413,
        )
    return selected
