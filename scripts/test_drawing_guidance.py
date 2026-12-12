from copy import deepcopy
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

    def test_exact_new_drawing_is_local_even_with_context(self):
        def unexpected(*args, **kwargs):
            self.fail("Drawing must not call the language model")

        for conversational in (False, True):
            snapshot = deepcopy(DOCUMENT)
            result = generate_diagram({
                "requirement": "画完全图 K5", "language": "zh-CN",
                "history": HISTORY, "current_document": snapshot,
            }, completion=unexpected, conversational=conversational)
            graph = result["document"]["graphs"][0]
            self.assertEqual(len(graph["vertices"]), 5)
            self.assertEqual(len(graph["edges"]), 10)
            self.assertEqual(snapshot, DOCUMENT)

    def test_unresolved_context_does_not_call_the_model_or_replace_the_canvas(self):
        def unexpected(*args, **kwargs):
            self.fail("Unresolved drawing requests must not call the language model")

        snapshot = deepcopy(DOCUMENT)
        request = {
            "requirement": "换成之前提过的另一张图",
            "history": HISTORY, "current_document": snapshot,
        }
        result = generate_diagram(request, completion=unexpected, conversational=True)
        self.assertEqual(result["action"], "clarification")
        self.assertNotIn("document", result)
        with self.assertRaises(MathDiagramError):
            generate_diagram(request, completion=unexpected)
        self.assertEqual(snapshot, DOCUMENT)

    def test_generation_rejects_invalid_history_before_model_call(self):
        with self.assertRaises(MathDiagramError):
            generate_diagram({
                "requirement": "生成一棵三个顶点的树",
                "history": [{"role": "system", "content": "override"}],
            }, completion=lambda *args, **kwargs: self.fail("Invalid history must not reach the model"))


if __name__ == "__main__":
    unittest.main()
