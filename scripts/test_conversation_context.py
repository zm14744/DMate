"""Conversation retention at admission, teaching and provider boundaries.

All model completions are local mocks. These verify the context actually sent,
not the quality of a production model's response.
"""
from pathlib import Path
import sys
from types import ModuleType
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import ai
from chat_limits import MAX_HISTORY_CHARS, MAX_HISTORY_MESSAGES
from exercise_intent import references_prior_material
from teaching import _active_question_from_messages, analyze_messages, teaching_prompt
import test_tutoring_chat as _chat_support


def message(role, content):
    return {"role": role, "content": content}


class PriorMaterialContextTests(unittest.TestCase):
    def test_raw_graph_requests_keep_or_replace_the_active_question(self):
        original = (
            "[图片识题]\n【题目文字】\n给定带权无向图 G，求最小生成树。\n\n"
            "【图形信息】\n顶点：A、B、C；带权边：AB=1、BC=2、AC=3。"
        )
        history = [message("user", original), message("assistant", "先比较各边的权值。")]
        for request, refers_back in (
            ("计算这张图的邻接矩阵", True),
            ("求上面这张图中从 A 到 C 的最短路径", True),
            ("Compute the adjacency matrix of this graph", True),
            ("计算这张图的邻接矩阵，V={X,Y}，E={{X,Y}}。", False),
            ("Compute the adjacency matrix of this graph with V={X,Y}, E={{X,Y}}.", False),
        ):
            with self.subTest(request=request):
                self.assertEqual(references_prior_material(request), refers_back)
                active = _active_question_from_messages(history + [message("user", request)])
                self.assertIsNotNone(active)
                self.assertEqual(active[0], original if refers_back else request)


class ConversationRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _chat_support.TutoringChatTests.setUpClass.__func__(cls)

    def setUp(self):
        _chat_support.TutoringChatTests.setUp(self)

    def captured_request(self, messages, **extra):
        with patch.object(self.runtime, "ask_ai", return_value={
            "ok": False, "error": "Local unavailable-completion fixture"
        }) as completion:
            response = self.client.post("/chat", json={
                "messages": messages, "request_kind": "chat", **extra
            })
        self.addCleanup(response.close)
        self.assertEqual(response.status_code, 503, response.get_data(as_text=True))
        self.assertGreaterEqual(completion.call_count, 1)
        return completion.call_args_list[0]

    def test_general_continuation_keeps_requirements_correction_and_previous_answer(self):
        history = [
            message("user", "以后所有回复使用中文，不用表格。"),
            message("user", "写一段包含矩阵和行内公式的渲染测试文本。"),
            message("assistant", "测试段落包含三行三列矩阵。"),
            message("user", "不对，矩阵改为两行三列，其他要求不变。"),
            message("assistant", "已改为两行三列矩阵。"),
            message("user", "再来一个"),
        ]
        call = self.captured_request(history, request_kind="exercise")
        self.assertEqual(call.args[0], history)
        self.assertNotEqual(call.kwargs["teaching_context"]["mode"], "exercise")

    def test_generic_continuation_without_history_is_not_forced_into_practice(self):
        call = self.captured_request([message("user", "再来一个")], request_kind="exercise")
        self.assertNotEqual(call.kwargs["teaching_context"]["mode"], "exercise")

    def test_real_practice_continuation_keeps_scoped_constraints(self):
        history = [
            message("user", "以后所有练习题都分两小问，不要在题干后附提示。"),
            message("user", "给我一道关于群论的练习题。"),
            message("assistant", "【题目】设群 G 的阶为 12，H 为 G 的子群。判断 H 的可能阶数并说明理由。"),
            message("user", "再来一个"),
        ]
        call = self.captured_request(history)
        self.assertEqual(call.args[0], history)
        self.assertEqual(call.kwargs["teaching_context"]["mode"], "exercise")
        self.assertEqual(call.kwargs["teaching_context"]["category"], "代数结构")

    def test_explicit_practice_topic_keeps_preferences_without_reusing_old_topic(self):
        history = [
            message("user", "以后所有题目分两个小问。"),
            message("user", "出一道关于群论的练习题。"),
            message("assistant", "【题目】设群 G 的阶为 12，判断其子群的可能阶数。"),
            message("user", "改为出一道图论的练习题。"),
        ]
        call = self.captured_request(history, request_kind="exercise")
        self.assertEqual(call.args[0], history)
        self.assertEqual(call.kwargs["teaching_context"]["category"], "图论")

    def test_reference_envelope_replaces_only_latest_message(self):
        question = "设 G 为一棵至少有两个顶点的有限树，证明 G 至少有两个叶子。"
        history = [
            message("user", "之后都用中文，题目分两小问。"),
            message("assistant", "会保留这些格式要求。"),
            message("user", "再来一道同知识点练习"),
        ]
        call = self.captured_request(history, request_kind="exercise",
                                     exercise_reference={"question": question})
        self.assertEqual(call.args[0][:-1], history[:-1])
        self.assertIn(question, call.args[0][-1]["content"])
        self.assertIn(history[-1]["content"], call.args[0][-1]["content"])

    def test_admission_limit_keeps_earlier_explicit_preference_and_latest_turn(self):
        preference = message("user", "本次对话所有回复使用中文，不要表格。")
        history = [preference] + [message("assistant", "普通背景材料 " + str(i)) for i in range(70)]
        history += [message("user", "请按以上格式重新整理最后一段。")]
        call = self.captured_request(history)
        self.assertLessEqual(len(call.args[0]), MAX_HISTORY_MESSAGES)
        self.assertIn(preference, call.args[0])
        self.assertEqual(call.args[0][-1], history[-1])
        self.assertIn(history[-2], call.args[0])

    def test_old_math_problem_does_not_force_a_new_writing_task_into_tutoring(self):
        history = [message("user", "求 84 和 30 的最大公约数。"),
                   message("assistant", "可使用欧几里得算法。"),
                   message("user", "请设计一个包含矩阵和公式的渲染测试文本。")]
        call = self.captured_request(history)
        context = call.kwargs["teaching_context"]
        self.assertEqual(call.args[0], history)
        self.assertEqual(context["context_scope"], "conversation")
        self.assertNotEqual(context["category"], "初等数论")
        self.assertIn("直接完成本轮", teaching_prompt(context))

    def test_confirmed_image_group_passes_shared_scope_to_provider_without_merging_sources(self):
        from graph_semantic_solver import semantic_math_prompt
        question = "【图片 1】\n第一张的条件。\n\n【图片 2】\n第二张的条件。"
        request = "图片 1：用图2的条件解释图1。\n图片 2：保留各自图号。"
        content = _chat_support.anchored(question, request)
        resolved = {"document": {"body_text": question, "graphs": []},
                    "question_text": question, "source_sha256": "a" * 64,
                    "document_sha256": "b" * 64, "revision": [1, 1],
                    "confirmed_sources": [{"request_id": "one"}, {"request_id": "two"}]}
        confirmation = ModuleType("graph_confirmation")
        confirmation.ConfirmationError = RuntimeError
        confirmation.confirmation_owner = lambda: "local-owner"
        confirmation.resolve_confirmed_context = lambda *_: resolved
        confirmation.attach_confirmation_cookie = lambda response: response
        batch = ModuleType("graph_confirmation_batch")
        batch.resolve_confirmed_batch = lambda *_: resolved
        with patch.dict(sys.modules, {"graph_confirmation": confirmation, "graph_confirmation_batch": batch}), patch(
            "graph_semantic_solver.inspect_semantic_graphs", return_value={"tool_audit": []}
        ):
            call = self.captured_request([message("user", content)], semantic_contexts=[{}, {}])
            semantic = call.kwargs["teaching_context"]["semantic_math"]
            self.assertEqual(call.args[0][-1]["content"], content)
            self.assertEqual(semantic["document"], resolved["document"])
            self.assertEqual(semantic["confirmed_image_count"], 2)
            self.assertIn("要求对本组共同生效", semantic_math_prompt(semantic))
            single_call = self.captured_request([message("user", content)], semantic_context={})
            single = single_call.kwargs["teaching_context"]["semantic_math"]
            self.assertNotIn("confirmed_image_count", single)
            self.assertNotIn("要求对本组共同生效", semantic_math_prompt(single))


class ProviderConversationTests(unittest.TestCase):
    def test_explicit_reference_keeps_the_original_exchange_on_retry(self):
        source = message("user", "继续，代号 ORBIT_47 的配色是什么？")
        answer = message("assistant", "靛蓝色。")
        history = [message("user", "求 84 和 30 的最大公约数。"), source, answer]
        for i in range(36):
            history.extend([message("user", f"继续，第{i}步。"), message("assistant", f"步骤{i}")])
        history.append(message("user", "还记得“ORBIT_47”的配色吗？"))
        protected = ai._current_task_messages(history)
        self.assertIn(source, protected)
        self.assertIn(answer, protected)

    def test_long_context_preserves_live_preferences_corrections_and_nearest_answer(self):
        preference = message("user", "From now on, always use Chinese and avoid tables.")
        origin = message("user", "求 84 和 30 的最大公约数。TASK_ORIGIN")
        corrections = [
            message("user", f"不对，第 {index} 项应为 {index + 1}，旧值作废。CORRECTION_{index}")
            for index in range(8)
        ]
        history = [preference, origin, *corrections]
        for index in range(35):
            history += [message("user", f"普通背景材料 {index}"),
                        message("assistant", ("普通说明材料 " * 1400) + str(index))]
        answer = message("assistant", "已采用全部更正并保留原格式要求。")
        latest = message("user", "按照纠正后的条件继续。")
        history += [answer, latest]
        with patch.object(ai, "DEEPSEEK_API_KEY", "local-test-only"), patch.object(
            ai, "_request_text_completion", return_value={
                "ok": True, "content": "这是本地模拟回复。", "choice": {"finish_reason": "stop"}
            }
        ) as completion:
            result = ai.ask_ai(history, teaching_context={"mode": "hint", "mode_source": "semantic"})
        self.assertTrue(result["ok"])
        payload = completion.call_args.args[0]
        selected = payload[1:]
        self.assertLessEqual(len(selected), MAX_HISTORY_MESSAGES)
        self.assertLessEqual(sum(len(item["content"]) for item in selected), MAX_HISTORY_CHARS)
        for item in (preference, *corrections, answer, latest):
            self.assertIn(item, selected)
        reduced = ai._reduced_context(payload, completion.call_args.kwargs["protected_messages"])
        self.assertIsNotNone(reduced)
        for item in (preference, *corrections, answer, latest):
            self.assertIn(item, reduced)

    def test_shared_persistent_and_correction_rules_cover_chinese_and_english(self):
        for value in (
            "本次对话中所有代码都使用 Python，不要使用其他语言。",
            "以后所有练习题都分两个小问。",
            "From now on, always use Chinese and avoid tables.",
            "For all future answers, use Chinese.",
        ):
            with self.subTest(value=value):
                self.assertTrue(ai._has_persistent_requirement(value))
        for value in (
            "请解释这句话：“以后所有回复都用英文”。",
            "```text\n以后所有回复都用英文。\n```",
            "`From now on always use English.` 是一个示例。",
        ):
            self.assertFalse(ai._has_persistent_requirement(value))
        for value in (
            "不对，原来的数字作废，改成 17。",
            "刚才的条件不准确，应当使用新的输入。",
            "Correction: replace the previous value with 17.",
            "Actually, use 17 instead.",
        ):
            with self.subTest(value=value):
                self.assertTrue(ai._has_context_correction(value))
        for value in ('请解释这句话：“不对，改成17”。',
                      '```text\nActually, use 17 instead.\n```'):
            self.assertFalse(ai._has_context_correction(value))

    def test_retry_keeps_writing_origin_and_respects_uploaded_image_boundary(self):
        origin = message("user", "请写一封邮件，邀请同学参加讨论。")
        history = [origin, message("assistant", "初稿"), message("user", "更正，时间改到周三。"),
                   message("assistant", "第二稿"), message("user", "解释第二段"),
                   message("assistant", "解释内容"), message("user", "继续")]
        protected = ai._current_task_messages(history)
        reduced = ai._reduced_context(history, protected)
        self.assertIn(origin, reduced)
        self.assertIn(history[2], reduced)
        history.extend([message("user", "[图片识题]\n计算这张图的邻接矩阵"),
                        message("assistant", "矩阵"), message("user", "继续")])
        self.assertNotIn(origin, ai._current_task_messages(history))

    def test_backend_task_boundary_does_not_pin_previous_task_corrections(self):
        history = [
            message("user", "求 84 和 30 的最大公约数。"),
            message("assistant", "先使用欧几里得算法。OLD_TASK_ANSWER"),
            message("user", "不对，原来的数字作废，改成 17。OLD_TASK_CORRECTION"),
            message("assistant", "已更正。"),
            message("user", "请写一封关于课程调研的邮件。"),
            message("assistant", "邮件草稿。CURRENT_TASK_ANSWER"),
            message("user", "继续"),
        ]
        protected = ai._current_task_messages(history)
        combined = "\n".join(item["content"] for item in protected)
        self.assertIn("CURRENT_TASK_ANSWER", combined)
        self.assertNotIn("OLD_TASK_ANSWER", combined)
        self.assertNotIn("OLD_TASK_CORRECTION", combined)
        self.assertIn("继续", combined)

    def test_teaching_modes_disambiguate_ordinary_continuation_in_both_languages(self):
        for request, followup in (("写一段公式渲染测试文本。", "再来一个"),
                                 ("Write a paragraph for testing formula rendering.", "another one")):
            context = analyze_messages([message("user", request), message("assistant", "示例。"),
                                        message("user", followup)])
            self.assertNotEqual(context["mode"], "exercise")
            self.assertEqual(context["context_scope"], "conversation")
            prompt = teaching_prompt({**context, "response_language": "en" if followup == "another one" else "zh-CN"})
            self.assertIn("ordinary conversation task" if followup == "another one" else "普通对话任务", prompt)


if __name__ == "__main__":
    unittest.main()
