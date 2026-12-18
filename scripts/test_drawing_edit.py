import json
import unittest
from copy import deepcopy

from math_diagram import MathDiagramError, generate_diagram


DOCUMENT = {
    "body_text": "",
    "graphs": [{
        "id": "G1",
        "name": "Cycle5",
        "directed": False,
        "weighted": False,
        "vertices": [
            {"id": "v1", "label": "1", "x": 0.5, "y": 0.1},
            {"id": "v2", "label": "2", "x": 0.9, "y": 0.4},
            {"id": "v3", "label": "3", "x": 0.7, "y": 0.9},
            {"id": "v4", "label": "4", "x": 0.3, "y": 0.9},
            {"id": "v5", "label": "5", "x": 0.1, "y": 0.4},
        ],
        "edges": [
            {"id": "e1", "from": "v1", "to": "v2", "direction": "undirected"},
            {"id": "e2", "from": "v2", "to": "v3", "direction": "undirected"},
            {"id": "e3", "from": "v3", "to": "v4", "direction": "undirected"},
            {"id": "e4", "from": "v4", "to": "v5", "direction": "undirected"},
            {"id": "e5", "from": "v5", "to": "v1", "direction": "undirected"},
        ],
    }],
}


def model_reply(operations, answer="已按要求修改当前图形。", action="edit"):
    value = {"action": action, "answer": answer}
    if operations is not None:
        value["operations"] = operations
    return {"ok": True, "content": json.dumps(value, ensure_ascii=False),
            "choice": {"finish_reason": "stop"}}


class DrawingEditTests(unittest.TestCase):
    def run_edit(self, requirement, operations, history=None, current_document=None, selected_graph_id=None):
        observed = []

        def completion(messages, **kwargs):
            observed.append((messages, kwargs))
            return model_reply(operations)

        snapshot = deepcopy(current_document or DOCUMENT)
        result = generate_diagram({
            "requirement": requirement,
            "language": "zh-CN",
            "history": history or [],
            "current_document": snapshot,
            "current_graph_id": selected_graph_id,
        }, completion=completion, conversational=True)
        return result, snapshot, observed

    def test_vertex_color_edit_updates_in_place_and_preserves_graph(self):
        result, original, observed = self.run_edit(
            "把第三个顶点改成红色。",
            [{"op": "update_vertex", "graph_id": "G1", "vertex_id": "v3",
              "properties": {"color": "red"}}],
            [{"role": "user", "content": "生成一个五阶环图。"},
             {"role": "assistant", "content": "已经生成五阶环图。"}],
            selected_graph_id="G1",
        )
        self.assertEqual(result["action"], "edit")
        self.assertEqual(len(result["document"]["graphs"]), 1)
        graph = result["document"]["graphs"][0]
        self.assertEqual(graph["vertices"][2]["color"], "red")
        self.assertEqual(graph["vertices"][:2], original["graphs"][0]["vertices"][:2])
        self.assertEqual(graph["edges"], original["graphs"][0]["edges"])
        self.assertEqual(graph["vertices"][2]["x"], original["graphs"][0]["vertices"][2]["x"])
        self.assertEqual(observed, [])
        self.assertEqual(result["target_graph_id"], "G1")

    def test_selected_graph_is_used_for_ordinal_vertex_edits(self):
        document = deepcopy(DOCUMENT)
        second = deepcopy(DOCUMENT["graphs"][0])
        second["id"] = "G2"
        second["name"] = "SecondGraph"
        id_map = {}
        for index, vertex in enumerate(second["vertices"], 1):
            old_id = vertex["id"]
            new_id = f"w{index}"
            id_map[old_id] = new_id
            vertex["id"] = new_id
        for index, edge in enumerate(second["edges"], 1):
            edge["id"] = f"f{index}"
            edge["from"] = id_map[edge["from"]]
            edge["to"] = id_map[edge["to"]]
        document["graphs"].append(second)

        result, original, observed = self.run_edit(
            "把第三个顶点改成蓝色。",
            [{"op": "update_vertex", "graph_id": "G2", "vertex_id": "w3",
              "properties": {"color": "blue"}}],
            current_document=document,
            selected_graph_id="G2",
        )
        self.assertEqual(observed, [])
        self.assertEqual(result["target_graph_id"], "G2")
        self.assertEqual(result["document"]["graphs"][0], original["graphs"][0])
        self.assertEqual(result["document"]["graphs"][1]["vertices"][2]["color"], "blue")

        result, _, calls = self.run_edit("把第一张图的第二条边改成虚线", [], current_document=document, selected_graph_id="G2")
        self.assertFalse(calls)
        self.assertEqual(result["target_graph_id"], "G1")
        self.assertEqual(result["document"]["graphs"][0]["edges"][1]["style"], "dashed")
        self.assertEqual(result["document"]["graphs"][1], second)
        history = [{"role":"user", "content":"把第一张图的第二条边改成虚线", "graph_id":"G1"},
                   {"role":"assistant", "content":result["answer"], "action":"edited", "graph_id":"G1"}]
        follow, _, calls = self.run_edit("换成实线", [], history, result["document"], "G1")
        self.assertFalse(calls)
        self.assertEqual(follow["document"]["graphs"][0]["edges"][1]["style"], "solid")

        ambiguous, _, calls = self.run_edit("把第二个顶点改成红色", [], current_document=document)
        self.assertEqual(ambiguous["action"], "clarification")
        self.assertFalse(calls)
        resumed, _, calls = self.run_edit("第一张", [], [
            {"role":"user","content":"把第二个顶点改成红色"},
            {"role":"assistant","content":ambiguous["answer"],"action":"clarification"},
        ], document)
        self.assertFalse(calls)
        self.assertEqual(resumed["target_graph_id"], "G1")
        self.assertEqual(resumed["document"]["graphs"][0]["vertices"][1]["color"], "red")
        blocked, _, calls = self.run_edit("给第一张图增加一个顶点", [
            {"op":"update_vertex", "graph_id":"G2", "vertex_id":"w1", "properties":{"color":"red"}}
        ], current_document=document, selected_graph_id="G2")
        self.assertEqual(blocked["action"], "clarification")
        self.assertNotIn("document", blocked)
        self.assertEqual(len(calls), 1)

        def guide(messages, **kwargs):
            source = json.loads(messages[-1]["content"])
            self.assertEqual([g["id"] for g in source["document"]["graphs"]], ["G1"])
            self.assertNotIn("OTHER_GRAPH_TURN", str(messages))
            self.assertIn("bridge_endpoints", source["program_facts"][0])
            return {"ok": True, "content": "请选中第一条边。"}

        guided = generate_diagram({"requirement":"怎么把第一张图的第一条边改成虚线？",
            "current_document":document, "current_graph_id":"G2",
            "history":[{"role":"user","content":"OTHER_GRAPH_TURN","graph_id":"G2"}]},
            completion=guide, conversational=True)
        self.assertEqual(guided["action"], "guidance")
        self.assertEqual(guided["target_graph_id"], "G1")
        self.assertNotIn("document", guided)

    def test_add_vertex_and_edge_preserves_existing_ids_and_topology(self):
        result, original, _ = self.run_edit(
            "在原图基础上增加一个顶点 D，并连接到第三个顶点。",
            [
                {"op": "add_vertex", "graph_id": "G1",
                 "vertex": {"id": "v6", "label": "D", "x": 0.5, "y": 0.98}},
                {"op": "add_edge", "graph_id": "G1",
                 "edge": {"id": "e6", "from": "v3", "to": "v6", "direction": "undirected"}},
            ],
        )
        graph = result["document"]["graphs"][0]
        self.assertEqual(len(graph["vertices"]), 6)
        self.assertEqual(len(graph["edges"]), 6)
        self.assertEqual([row["id"] for row in graph["vertices"][:5]],
                         [row["id"] for row in original["graphs"][0]["vertices"]])
        self.assertEqual([row["id"] for row in graph["edges"][:5]],
                         [row["id"] for row in original["graphs"][0]["edges"]])
        self.assertEqual(graph["edges"][-1]["from"], "v3")
        self.assertEqual(graph["edges"][-1]["to"], "v6")

    def test_changing_graph_to_directed_synchronizes_every_edge(self):
        result, _, _ = self.run_edit(
            "把当前图改成有向图。",
            [{"op": "update_graph", "graph_id": "G1",
              "properties": {"directed": True}}],
        )
        graph = result["document"]["graphs"][0]
        self.assertTrue(graph["directed"])
        self.assertTrue(all(edge["direction"] == "forward" for edge in graph["edges"]))

    def test_invalid_model_patch_never_returns_a_partially_modified_document(self):
        observed = []

        def completion(messages, **kwargs):
            observed.append(True)
            return model_reply([
                {"op": "add_edge", "graph_id": "G1",
                 "edge": {"id": "e-new", "from": "v1", "to": "missing", "direction": "undirected"}}
            ])

        with self.assertRaises(MathDiagramError):
            generate_diagram({
                "requirement": "增加一条连接到不存在顶点的边。",
                "language": "zh-CN",
                "history": [],
                "current_document": deepcopy(DOCUMENT),
            }, completion=completion, conversational=True)
        self.assertTrue(observed)

    def test_read_only_canvas_question_uses_guidance_without_modifying_document(self):
        observed = []

        def completion(messages, **kwargs):
            observed.append(messages)
            return {"ok": True, "content": "当前图形包含五个顶点和五条边。"}

        snapshot = deepcopy(DOCUMENT)
        result = generate_diagram({
            "requirement": "解释一下当前图的结构。",
            "language": "zh-CN",
            "history": [{"role": "user", "content": "请保留现有顶点和边，不要擅自修改。"}],
            "current_document": snapshot,
        }, completion=completion, conversational=True)
        self.assertEqual(result["action"], "guidance")
        self.assertNotIn("document", result)
        self.assertEqual(snapshot, DOCUMENT)
        self.assertTrue(observed)

    def test_new_graph_generation_still_uses_local_constructor(self):
        def unexpected(*args, **kwargs):
            self.fail("A new supported graph must not use the edit model.")

        for requirement, vertices, edges in (
            ("生成完全图 K5。", 5, 10),
            ("在当前画板里添加一个完全图 K3。", 3, 3),
        ):
            with self.subTest(requirement=requirement):
                result = generate_diagram({
                    "requirement": requirement,
                    "language": "zh-CN",
                    "history": [],
                    "current_document": deepcopy(DOCUMENT),
                }, completion=unexpected, conversational=True)
                self.assertEqual(result["action"], "generate")
                self.assertEqual(len(result["document"]["graphs"][0]["vertices"]), vertices)
                self.assertEqual(len(result["document"]["graphs"][0]["edges"]), edges)


if __name__ == "__main__":
    unittest.main()
