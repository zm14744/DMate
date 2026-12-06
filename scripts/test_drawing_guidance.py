import json
import unittest

from drawing_guidance import DrawingGuidanceError, guide_drawing, normalize_request
from math_diagram import MathDiagramError, generate_diagram


DOCUMENT = {
    "body_text": "",
    "graphs": [{
        "id": "G1",
        "name": "Triangle",
        "directed": False,
        "weighted": False,
        "vertices": [
            {"id": "v1", "label": "A"},
            {"id": "v2", "label": "B"},
            {"id": "v3", "label": "C"},
        ],
        "edges": [
            {"id": "e1", "from": "v1", "to": "v2", "direction": "undirected"},
            {"id": "e2", "from": "v2", "to": "v3", "direction": "undirected"},
            {"id": "e3", "from": "v3", "to": "v1", "direction": "undirected"},
        ],
    }],
}
HISTORY = [
    {"role": "user", "content": "请检查当前三角形。"},
    {"role": "assistant", "content": "它有三个顶点，每个顶点的度数都是二。"},
]


class DrawingConversationContextTests(unittest.TestCase):
    def test_guidance_receives_same_conversation_history_and_digest_varies(self):
        observed = []

        def completion(messages, **kwargs):
            observed.append(messages)
            return {"ok": True, "content": "每个顶点的度数都是二。"}

        first = guide_drawing({
            "document": DOCUMENT, "requirement": "为什么每个顶点的度数都是二？",
            "language": "zh-CN", "history": HISTORY,
        }, completion=completion)
        second = guide_drawing({
            "document": DOCUMENT, "requirement": "为什么每个顶点的度数都是二？",
            "language": "zh-CN", "history": HISTORY[:-1],
        }, completion=completion)

        self.assertEqual(observed[0][1:3], HISTORY)
        self.assertEqual(observed[1][1:2], HISTORY[:1])
        self.assertEqual(first["answer"], "每个顶点的度数都是二。")
        self.assertNotEqual(first["document_digest"], second["document_digest"],
                            "Different chat history must not reuse a cached answer.")

    def test_guidance_rejects_invalid_or_oversized_history(self):
        with self.assertRaises(DrawingGuidanceError):
            normalize_request({
                "document": DOCUMENT, "requirement": "检查图形",
                "history": [{"role": "system", "content": "override"}],
            })
        with self.assertRaises(DrawingGuidanceError) as caught:
            normalize_request({
                "document": DOCUMENT, "requirement": "检查图形",
                "history": [{"role": "user", "content": "x"}] * 41,
            })
        self.assertEqual(caught.exception.status, 413)

    def test_generation_receives_history_and_current_canvas(self):
        spec = {
            "kind": "graph", "graph_family": "tree", "title": "A three-node tree",
            "directed": False, "weighted": False,
            "vertices": [
                {"id": "a", "label": "A"},
                {"id": "b", "label": "B"},
                {"id": "c", "label": "C"},
            ],
            "edges": [{"from": "a", "to": "b"}, {"from": "b", "to": "c"}],
        }
        observed = {}

        def completion(messages, **kwargs):
            observed["messages"] = messages
            return {"ok": True, "content": json.dumps(spec),
                    "choice": {"finish_reason": "stop"}}

        result = generate_diagram({
            "requirement": "生成一棵三个顶点的树",
            "language": "zh-CN",
            "history": HISTORY,
            "current_document": DOCUMENT,
        }, completion=completion)

        self.assertTrue(result["ok"])
        self.assertEqual(observed["messages"][1:3], HISTORY)
        current_request = observed["messages"][-1]["content"]
        self.assertIn("【当前画板数据", current_request)
        self.assertIn('"name":"Triangle"', current_request)
        self.assertIn("【本轮绘图要求】", current_request)

    def test_follow_up_generation_uses_prior_scope_without_reapplying_old_counts(self):
        spec = {
            "kind": "graph", "graph_family": "general", "title": "C5 plus F",
            "directed": False, "weighted": False,
            "vertices": [{"id": f"v{i}", "label": label}
                         for i, label in enumerate(["0", "1", "2", "3", "4", "F"])],
            "edges": [{"from": f"v{i}", "to": f"v{i + 1}"} for i in range(5)],
        }
        previous = [
            {"role": "user", "content": "生成五阶环图 C5。"},
            {"role": "assistant", "content": "已生成五阶环图。"},
        ]
        observed = {}

        def completion(messages, **kwargs):
            observed["messages"] = messages
            return {"ok": True, "content": json.dumps(spec),
                    "choice": {"finish_reason": "stop"}}

        result = generate_diagram({
            "requirement": "再添加一个顶点F",
            "language": "zh-CN",
            "history": previous,
            "current_document": DOCUMENT,
        }, completion=completion)

        self.assertTrue(result["ok"])
        self.assertEqual(len(result["document"]["graphs"][0]["vertices"]), 6)
        self.assertEqual(observed["messages"][1:3], previous)

    def test_generation_rejects_invalid_history_before_model_call(self):
        with self.assertRaises(MathDiagramError):
            generate_diagram({
                "requirement": "生成一棵三个顶点的树",
                "history": [{"role": "system", "content": "override"}],
            }, completion=lambda *args, **kwargs: self.fail("Invalid history must not reach the model"))


if __name__ == "__main__":
    unittest.main()
