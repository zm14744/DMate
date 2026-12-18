"""Generate validated, editable mathematical diagrams for DMate.

Drawing requests resolve to local mathematical constructors. Graphviz supplies
coordinates. Text-only guidance is handled by the separate guidance service.
"""
from __future__ import annotations

import json
import math
import re
import unicodedata

import networkx as nx
from jsonschema import Draft202012Validator

from server_i18n import localized, normalize_language
from drawing_context import DrawingContextError, normalize_drawing_history, drawing_targets, graph_clarification
from drawing_examples import (
    drawing_subject, example_type, example_type_list, repeated_example_type, sample_example,
)
from finite_algebra_diagrams import (
    AlgebraStructureError, cayley_structure, ideal_structure, standard_lattice_structure,
    subgroup_structure, zero_divisor_structure, semigroup_cayley_structure,
)
from discrete_structure_diagrams import DiscreteStructureError, construct_discrete_structure
from logic_structure_diagrams import construct_logic_tree


MAX_REQUIREMENT = 2000
MAX_REQUEST_BYTES = 450_000
MAX_HISTORY_MESSAGES = 64
MAX_HISTORY_MESSAGE_CHARS = 42_000
MAX_HISTORY_CHARS = 120_000
MAX_CONTEXT_DOCUMENT_BYTES = 220_000
MAX_VERTICES = 80
MAX_EDGES = 240


class MathDiagramError(ValueError):
    def __init__(self, code, message, *, status=400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


_OPERATION_TABLE_SCHEMA = {
    "type": "array", "minItems": 1, "maxItems": 16,
    "items": {"type": "array", "minItems": 1, "maxItems": 16,
              "items": {"type": "integer", "minimum": 0, "maximum": 15}},
}
_ALGEBRA_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["family"],
    "properties": {
        "family": {"type": "string", "enum": ["cyclic", "product_cyclic", "dihedral", "symmetric", "klein", "quaternion", "zn", "product_zn", "finite_field", "modular_multiplication", "left_zero", "right_zero", "table"]},
        "parameter": {"type": "integer", "minimum": 1, "maximum": 24},
        "moduli": {"type": "array", "minItems": 1, "maxItems": 4, "items": {"type": "integer", "minimum": 1, "maximum": 24}},
        "labels": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"type": "string", "minLength": 1, "maxLength": 24}},
        "addition_table": _OPERATION_TABLE_SCHEMA,
        "multiplication_table": _OPERATION_TABLE_SCHEMA,
    },
}

_STRUCTURE_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "family": {"enum": ["complete", "complete_bipartite", "complete_multipartite", "path", "cycle", "star", "wheel", "hypercube", "petersen"]},
        "order": {"type": "integer", "minimum": 1, "maximum": MAX_VERTICES},
        "parts": {"type": "array", "minItems": 2, "maxItems": 16, "items": {"type": "integer", "minimum": 1, "maximum": MAX_VERTICES}},
        "dimension": {"type": "integer", "minimum": 0, "maximum": 6},
        "branching": {"type": "integer", "minimum": 1, "maximum": 8},
        "height": {"type": "integer", "minimum": 0, "maximum": 6},
        "number": {"type": "integer", "minimum": 2, "maximum": 1000000000},
        "initial": {"type": "integer", "minimum": 1, "maximum": 1000000000},
        "divisor": {"type": "integer", "minimum": 2, "maximum": 8},
        "base": {"type": "integer", "minimum": 1, "maximum": 1000000000},
        "root_label": {"type": "string", "minLength": 1, "maxLength": 80},
        "choices": {"type": "array", "maxItems": 6,
                    "items": {"type": "array", "minItems": 1, "maxItems": 16,
                              "items": {"type": "string", "minLength": 1, "maxLength": 80}}},
        "frequencies": {"type": "array", "minItems": 2, "maxItems": 32,
                        "items": {"type": "object", "additionalProperties": False, "required": ["symbol", "weight"],
                                  "properties": {"symbol": {"type": "string", "minLength": 1, "maxLength": 24},
                                                 "weight": {"type": "number", "exclusiveMinimum": 0, "maximum": 1000000000000}}}},
        "alphabet": {"type": "array", "minItems": 1, "maxItems": 8, "items": {"type": "string", "minLength": 1, "maxLength": 1}},
        "forbidden": {"type": "array", "maxItems": 8, "items": {"type": "string", "minLength": 1, "maxLength": 6}},
    },
}


_MODEL_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["kind", "title"],
    "properties": {
        "kind": {"enum": ["graph", "standard_graph", "rooted_tree", "full_mary_tree", "huffman_tree", "factor_tree", "choice_tree", "recursion_tree", "word_transition_graph", "logic_tree", "relation_graph", "semigroup_cayley", "monoid_cayley", "hasse", "lattice", "standard_lattice", "cyclic_cayley", "cyclic_subgroup_lattice", "ideal_lattice_zn", "zero_divisor_graph", "finite_group_cayley", "finite_subgroup_lattice", "finite_ideal_lattice", "finite_zero_divisor_graph", "unsupported"]},
        "graph_family": {"enum": ["general", "simple", "complete", "bipartite", "complete_bipartite", "tree", "forest", "path", "cycle", "regular", "multigraph"]},
        "title": {"type": "string", "minLength": 1, "maxLength": 80},
        "directed": {"type": ["boolean", "null"]},
        "weighted": {"type": ["boolean", "null"]},
        "vertices": {
            "type": ["array", "null"], "maxItems": MAX_VERTICES,
            "items": {
                "type": "object", "additionalProperties": False,
                "required": ["id", "label"],
                "properties": {
                    "id": {"type": "string", "minLength": 1, "maxLength": 32},
                    "label": {"type": "string", "minLength": 1, "maxLength": 80},
                },
            },
        },
        "edges": {
            "type": ["array", "null"], "maxItems": MAX_EDGES,
            "items": {
                "type": "object", "additionalProperties": False,
                "required": ["from", "to"],
                "properties": {
                    "from": {"type": "string", "minLength": 1, "maxLength": 32},
                    "to": {"type": "string", "minLength": 1, "maxLength": 32},
                    "direction": {"enum": ["forward", "undirected"]},
                    "weight": {"type": ["string", "number", "null"], "maxLength": 80},
                    "edge_label": {"type": ["string", "null"], "maxLength": 80},
                },
            },
        },
        "order_relations": {
            "type": ["array", "null"], "maxItems": 2000,
            "items": {
                "type": "array", "minItems": 2, "maxItems": 2,
                "items": {"type": "string", "minLength": 1, "maxLength": 32},
            },
        },
        "relation_pairs": {"type": "array", "maxItems": 2000,
                           "items": {"type": "array", "minItems": 2, "maxItems": 2, "items": {"type": "string", "minLength": 1, "maxLength": 32}}},
        "relation_closure": {"enum": ["none", "reflexive", "symmetric", "transitive", "reflexive_transitive", "equivalence"]},
        "root": {"type": "string", "minLength": 1, "maxLength": 32},
        "structure": _STRUCTURE_SCHEMA,
        "expression": {"type": "string", "minLength": 1, "maxLength": 500},
        "modulus": {"type": ["integer", "null"], "minimum": 2, "maximum": 30},
        "generators": {
            "type": ["array", "null"], "maxItems": 8,
            "items": {"type": ["integer", "string"], "maxLength": 24},
        },
        "group": _ALGEBRA_SCHEMA,
        "ring": _ALGEBRA_SCHEMA,
        "semigroup": _ALGEBRA_SCHEMA,
        "lattice": {
            "type": "object", "additionalProperties": False, "required": ["family"],
            "properties": {"family": {"enum": ["boolean", "divisors", "diamond", "pentagon"]},
                           "parameter": {"type": "integer", "minimum": 1, "maximum": 120}},
        },
        "reason": {"type": ["string", "null"], "maxLength": 300},
    },
}
_MODEL_VALIDATOR = Draft202012Validator(_MODEL_SCHEMA)
_ERRORS_EN = {
    "请描述需要生成的数学图。": "Describe the mathematical diagram you want to generate.",
    "AI没有返回有效答复，请重试。": "The assistant returned no valid reply. Try again.",
    "绘图要求不能超过2000字。": "The drawing request cannot exceed 2,000 characters.",
    "数学图生成服务繁忙，请稍后重试。": "The diagram generator is busy. Please try again later.",
    "数学图生成暂时不可用，请稍后重试。": "The diagram generator is temporarily unavailable.",
    "模型没有返回有效的数学图结构，请调整描述后重试。": "The model did not return a valid mathematical diagram. Refine the request and try again.",
    "该数学结构暂不支持自动生成。": "This mathematical structure is not supported yet.",
    "图形顶点编号重复或格式无效。": "Vertex IDs are duplicated or invalid.",
    "图形顶点标签无效。": "A vertex label is invalid.",
    "边引用了不存在的顶点。": "An edge references a missing vertex.",
    "边方向与图类型不一致。": "An edge direction conflicts with the graph type.",
    "带权图的每条边都必须提供权值。": "Every edge in a weighted graph must have a weight.",
    "图形超过当前原型的规模限制。": "The diagram exceeds this prototype's size limit.",
    "图族结构与定义不符，请调整绘图要求。": "The generated graph does not satisfy its stated graph-family definition.",
    "生成的数学图不符合请求中明确指定的结构或参数，请重试。": "The generated diagram does not match the structure or parameters explicitly requested. Please try again.",
    "哈斯图关系包含自反关系或未知元素。": "The Hasse relation contains a reflexive pair or an unknown element.",
    "哈斯图关系存在有向环，不构成偏序结构。": "The Hasse relation contains a directed cycle and is not a partial order.",
    "生成元不能生成整个循环群。": "The supplied generators do not generate the whole cyclic group.",
    "循环群的生成元无效。": "The cyclic-group generators are invalid.",
    "Z_n 必须是合数，才能构造非零零因子图。": "Z_n must be composite to construct a nonzero zero-divisor graph.",
    "AI 返回内容不完整，请重试。": "The AI response was incomplete. Please try again.",
    "AI生成仅支持离散数学中的有限结构图，请描述具体的图、关系、群、格或环。": "AI generation supports finite structures in discrete mathematics. Describe a concrete graph, relation, group, lattice, or ring.",
    "该偏序不构成格：每对元素必须有唯一的上确界和下确界。": "This partial order is not a lattice: every pair must have a unique join and meet.",
    "有限代数结构无效或超过支持规模，请检查群、环及生成元的完整定义。": "The finite algebraic structure is invalid or exceeds the supported size. Check the complete group, ring, and generator definitions.",
    "函数、映射、表格和韦恩图不在AI生成范围内。": "Functions, mappings, tables, and Venn diagrams are excluded from AI generation.",
    "有限关系的元素、关系对或闭包类型无效。": "The finite relation elements, pairs, or closure type are invalid.",
    "根树必须有明确的根，且每个其他节点有唯一父节点。": "A rooted tree must have a specified root and exactly one parent for every other node.",
    "离散结构的参数无效、定义不完整或超过支持规模。": "The discrete structure has invalid parameters, lacks a complete definition, or exceeds the supported size.",
    "当前画板还没有可修改的图形，请先生成或添加图形。": "There is no drawing to edit yet. Generate or add a graph first.",
    "AI 图形修改服务暂时不可用，请稍后重试。": "The AI drawing editor is temporarily unavailable. Please try again later.",
    "当前画板及必要对话上下文超过模型容量，请精简画板后重试。": "The current canvas and required conversation context exceed the model's context limit. Simplify the canvas and try again.",
    "AI 图形修改超时，请重试。": "The AI drawing edit timed out. Please try again.",
    "AI 图形修改连接失败，请重试。": "The AI drawing editor could not be reached. Please try again.",
    "修改结果不符合画板结构要求，未应用任何更改。": "The proposed changes did not pass canvas validation. Nothing was applied.",
    "带权图的每条边都必须有权值；请补充缺失的权值。": "Every edge in a weighted graph needs a weight. Supply the missing weights.",
}


def _localize_error(error, language):
    error.message = localized(error.message, _ERRORS_EN.get(error.message, error.message), language)
    error.args = (error.message,)
    return error


def _normalize_history(value, requirement='', selected_graph_id=None):
    try:
        return normalize_drawing_history(value, requirement, selected_graph_id)
    except DrawingContextError as error:
        raise MathDiagramError(error.code, error.message, status=error.status) from error


def _normalize_request(payload):
    language = normalize_language(payload.get("language") if isinstance(payload, dict) else None)
    if not isinstance(payload, dict) or set(payload) - {"requirement", "language", "history", "current_document", "current_graph_id"}:
        raise MathDiagramError("invalid_math_diagram_request", "请描述需要生成的数学图。")
    requirement = payload.get("requirement")
    if not isinstance(requirement, str) or not requirement.strip():
        raise MathDiagramError("empty_math_diagram_request", "请描述需要生成的数学图。")
    if len(requirement) > MAX_REQUIREMENT:
        raise MathDiagramError("math_diagram_request_too_large", "绘图要求不能超过2000字。", status=413)
    history = _normalize_history(payload.get("history"), requirement, payload.get("current_graph_id"))
    current_document = payload.get("current_document")
    if current_document is not None:
        if not isinstance(current_document, dict):
            raise MathDiagramError("invalid_math_diagram_context", "当前画板内容无法读取，请重试。")
        try:
            encoded = _json(current_document)
        except (TypeError, ValueError, RecursionError) as exc:
            raise MathDiagramError("invalid_math_diagram_context", "当前画板内容无法读取，请重试。") from exc
        if len(encoded.encode()) > MAX_CONTEXT_DOCUMENT_BYTES:
            raise MathDiagramError("math_diagram_context_too_large", "当前画板内容过大，请先简化画板。", status=413)
    current_graph_id = payload.get("current_graph_id")
    if current_graph_id is not None:
        if (not isinstance(current_graph_id, str) or not current_graph_id
                or current_document is None
                or not any(isinstance(graph, dict) and graph.get("id") == current_graph_id
                           for graph in current_document.get("graphs", []))):
            raise MathDiagramError("invalid_math_diagram_context", "当前选中的图形无法读取，请重试。")
    return requirement.strip(), language, history, current_document, current_graph_id


def _title(spec):
    title = spec.get("title")
    if not isinstance(title, str) or not title.strip() or len(title) > 80 or any(ord(ch) < 32 for ch in title):
        raise MathDiagramError("invalid_math_diagram_title", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
    return title.strip()[:80]


def _vertices(spec):
    rows = spec.get("vertices")
    if not isinstance(rows, list) or not rows or len(rows) > MAX_VERTICES:
        raise MathDiagramError("invalid_math_diagram_vertices", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
    vertices, seen = [], set()
    for row in rows:
        if not isinstance(row, dict):
            raise MathDiagramError("invalid_math_diagram_vertices", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
        vertex_id, label = row.get("id"), row.get("label")
        if not isinstance(vertex_id, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,31}", vertex_id) or vertex_id in seen:
            raise MathDiagramError("invalid_math_diagram_vertex_id", "图形顶点编号重复或格式无效。", status=502)
        if not isinstance(label, str) or not label.strip() or len(label) > 80 or any(ord(ch) < 32 for ch in label):
            raise MathDiagramError("invalid_math_diagram_vertex_label", "图形顶点标签无效。", status=502)
        seen.add(vertex_id)
        vertices.append({"id": vertex_id, "label": label.strip()})
    return vertices, seen


def _document(title, directed, weighted, vertices, edges):
    if len(vertices) > MAX_VERTICES or len(edges) > MAX_EDGES:
        raise MathDiagramError("math_diagram_too_large", "图形超过当前原型的规模限制。", status=413)
    return {
        "body_text": "",
        "graphs": [{
            "id": "G1",
            "name": title,
            "directed": bool(directed),
            "weighted": bool(weighted),
            "vertices": vertices,
            "edges": edges,
        }],
    }


def _validate_graph_family(family, directed, vertices, edges):
    allowed = {"general", "simple", "complete", "bipartite", "complete_bipartite",
               "tree", "forest", "path", "cycle", "regular", "multigraph"}
    if family not in allowed:
        raise MathDiagramError("invalid_graph_family", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
    if family in {"general", "multigraph"}:
        return
    if family in {"complete", "bipartite", "complete_bipartite", "tree", "forest", "path", "cycle", "regular"} and directed:
        raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)

    graph = nx.DiGraph() if directed else nx.Graph()
    graph.add_nodes_from(vertex["id"] for vertex in vertices)
    seen = set()
    for edge in edges:
        pair = (edge["from"], edge["to"])
        key = pair if directed else tuple(sorted(pair))
        if pair[0] == pair[1] or key in seen:
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
        seen.add(key)
        graph.add_edge(*pair)

    if family == "simple":
        return
    if family == "complete":
        count = len(vertices)
        if graph.number_of_edges() != count * (count - 1) // 2:
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "bipartite":
        if not nx.is_bipartite(graph):
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "complete_bipartite":
        if len(vertices) < 2 or not nx.is_connected(graph) or not nx.is_bipartite(graph):
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
        coloring = nx.algorithms.bipartite.color(graph)
        left = sum(color == 0 for color in coloring.values())
        right = len(vertices) - left
        if not left or not right or graph.number_of_edges() != left * right:
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "tree":
        if not nx.is_tree(graph):
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "forest":
        if not nx.is_forest(graph):
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "path":
        if not vertices or not nx.is_tree(graph) or max(dict(graph.degree()).values(), default=0) > 2:
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "cycle":
        if len(vertices) < 3 or not nx.is_connected(graph) or any(degree != 2 for _, degree in graph.degree()):
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)
    elif family == "regular":
        degrees = {degree for _, degree in graph.degree()}
        if len(degrees) > 1:
            raise MathDiagramError("graph_family_mismatch", "图族结构与定义不符，请调整绘图要求。", status=502)


def _build_graph(spec):
    vertices, vertex_ids = _vertices(spec)
    directed = spec.get("directed", False)
    weighted = spec.get("weighted", False)
    if not isinstance(directed, bool) or not isinstance(weighted, bool):
        raise MathDiagramError("invalid_math_diagram_type", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
    rows = spec.get("edges")
    if not isinstance(rows, list) or len(rows) > MAX_EDGES:
        raise MathDiagramError("invalid_math_diagram_edges", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
    edges = []
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict) or row.get("from") not in vertex_ids or row.get("to") not in vertex_ids:
            raise MathDiagramError("invalid_math_diagram_endpoint", "边引用了不存在的顶点。", status=502)
        direction = row.get("direction", "forward" if directed else "undirected")
        if direction not in ("forward", "undirected") or (directed and direction != "forward") or (not directed and direction != "undirected"):
            raise MathDiagramError("invalid_math_diagram_edge_direction", "边方向与图类型不一致。", status=502)
        edge = {"id": "e" + str(index), "from": row["from"], "to": row["to"], "direction": direction}
        weight = row.get("weight")
        if weighted:
            if (isinstance(weight, bool) or not isinstance(weight, (str, int, float))
                    or isinstance(weight, float) and not math.isfinite(weight)
                    or str(weight).strip() == ""
                    or isinstance(weight, str) and (len(weight) > 80 or any(ord(ch) < 32 for ch in weight))):
                raise MathDiagramError("missing_math_diagram_weight", "带权图的每条边都必须提供权值。", status=502)
            edge["weight"] = weight
        elif weight is not None:
            raise MathDiagramError("unexpected_math_diagram_weight", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
        label = row.get("edge_label")
        if label is not None:
            if not isinstance(label, str) or len(label) > 80 or any(ord(ch) < 32 for ch in label):
                raise MathDiagramError("invalid_math_diagram_edge_label", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
            if label:
                edge["edge_label"] = label
        edges.append(edge)
    _validate_graph_family(spec.get("graph_family", "general"), directed, vertices, edges)
    return _document(_title(spec), directed, weighted, vertices, edges), "graph"


def _build_hasse(spec, *, require_lattice=False):
    vertices, vertex_ids = _vertices(spec)
    relations = spec.get("order_relations")
    if not isinstance(relations, list) or len(relations) > 2000:
        raise MathDiagramError("invalid_hasse_relations", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
    order = nx.DiGraph()
    order.add_nodes_from(vertex_ids)
    seen = set()
    for pair in relations:
        if not isinstance(pair, list) or len(pair) != 2:
            raise MathDiagramError("invalid_hasse_relation", "模型没有返回有效的数学图结构，请调整描述后重试。", status=502)
        lower, upper = pair
        if lower not in vertex_ids or upper not in vertex_ids or lower == upper:
            raise MathDiagramError("invalid_hasse_relation", "哈斯图关系包含自反关系或未知元素。", status=502)
        if (lower, upper) not in seen:
            order.add_edge(lower, upper)
            seen.add((lower, upper))
    if not nx.is_directed_acyclic_graph(order):
        raise MathDiagramError("invalid_hasse_order", "哈斯图关系存在有向环，不构成偏序结构。", status=422)
    if require_lattice:
        closure = nx.transitive_closure_dag(order)
        above = {item: {item} | set(closure.successors(item)) for item in vertex_ids}
        below = {item: {item} | set(closure.predecessors(item)) for item in vertex_ids}
        for left in vertex_ids:
            for right in vertex_ids:
                uppers, lowers = above[left] & above[right], below[left] & below[right]
                joins = [candidate for candidate in uppers if uppers <= above[candidate]]
                meets = [candidate for candidate in lowers if lowers <= below[candidate]]
                if len(joins) != 1 or len(meets) != 1:
                    raise MathDiagramError("invalid_finite_lattice", "该偏序不构成格：每对元素必须有唯一的上确界和下确界。", status=422)
    # Whether the model supplied covers or all comparable pairs, the unique
    # transitive reduction of this DAG is the Hasse edge set.
    reduced = nx.transitive_reduction(order)
    edges = [
        {"id": "e" + str(index), "from": lower, "to": upper, "direction": "undirected"}
        for index, (lower, upper) in enumerate(sorted(reduced.edges()), 1)
    ]
    return _document(_title(spec), False, False, vertices, edges), "hasse"


def _build_cyclic_cayley(spec):
    modulus = spec.get("modulus")
    generators = spec.get("generators")
    if not isinstance(modulus, int) or isinstance(modulus, bool) or not 2 <= modulus <= 24:
        raise MathDiagramError("invalid_cyclic_modulus", "循环群的生成元无效。", status=502)
    if not isinstance(generators, list) or not generators or len(generators) > 8:
        raise MathDiagramError("invalid_cyclic_generators", "循环群的生成元无效。", status=502)
    normalized = []
    for value in generators:
        if not isinstance(value, int) or isinstance(value, bool):
            raise MathDiagramError("invalid_cyclic_generators", "循环群的生成元无效。", status=502)
        value %= modulus
        if value == 0 or value in normalized:
            raise MathDiagramError("invalid_cyclic_generators", "循环群的生成元无效。", status=502)
        normalized.append(value)
    if math.gcd(modulus, *normalized) != 1:
        raise MathDiagramError("cyclic_generators_do_not_generate", "生成元不能生成整个循环群。", status=422)
    vertices = [{"id": "v" + str(i), "label": str(i)} for i in range(modulus)]
    symmetric = all((-generator) % modulus in normalized for generator in normalized)
    edges, seen = [], set()
    for value in range(modulus):
        for generator in normalized:
            target = (value + generator) % modulus
            if symmetric:
                key = tuple(sorted((value, target)))
                if key in seen:
                    continue
                seen.add(key)
                edges.append({"id": "e" + str(len(edges) + 1), "from": "v" + str(key[0]),
                              "to": "v" + str(key[1]), "direction": "undirected"})
            else:
                edges.append({"id": "e" + str(len(edges) + 1), "from": "v" + str(value),
                              "to": "v" + str(target), "direction": "forward",
                              "edge_label": "+" + str(generator)})
    title = _title(spec)
    return _document(title, not symmetric, False, vertices, edges), "cyclic_cayley"


def _build_cyclic_lattice(spec, kind):
    modulus = spec.get("modulus")
    if not isinstance(modulus, int) or isinstance(modulus, bool) or not 2 <= modulus <= 30:
        raise MathDiagramError("invalid_lattice_modulus", "循环群或环的模数无效。", status=502)
    divisors = [value for value in range(1, modulus + 1) if modulus % value == 0]
    if kind == "cyclic_subgroup_lattice":
        vertices = [{"id": "d" + str(value), "label": "⟨" + str(value) + "⟩"} for value in divisors]
    else:
        vertices = [{"id": "d" + str(value), "label": "(" + str(value) + ")"} for value in divisors]
    relations = [
        ["d" + str(lower), "d" + str(upper)]
        for lower in divisors for upper in divisors
        if lower != upper and lower % upper == 0
    ]
    return _build_hasse({
        "title": _title(spec),
        "vertices": vertices,
        "order_relations": relations,
    })


def _build_zero_divisor_graph(spec):
    modulus = spec.get("modulus")
    if not isinstance(modulus, int) or isinstance(modulus, bool) or not 4 <= modulus <= 30 or all(modulus % p for p in range(2, int(math.sqrt(modulus)) + 1)):
        raise MathDiagramError("zero_divisor_modulus_not_composite", "Z_n 必须是合数，才能构造非零零因子图。", status=422)
    elements = [value for value in range(1, modulus) if math.gcd(value, modulus) > 1]
    vertices = [{"id": "v" + str(value), "label": str(value)} for value in elements]
    edges = []
    for index, left in enumerate(elements):
        for right in elements[index + 1:]:
            if (left * right) % modulus == 0:
                edges.append({"id": "e" + str(len(edges) + 1), "from": "v" + str(left),
                              "to": "v" + str(right), "direction": "undirected"})
    return _document(_title(spec), False, False, vertices, edges), "zero_divisor_graph"


def _build_finite_algebra(spec):
    kind = spec.get("kind")
    try:
        if kind in ("finite_group_cayley", "semigroup_cayley", "monoid_cayley"):
            labels, pairs = (cayley_structure(spec.get("group"), spec.get("generators"))
                             if kind == "finite_group_cayley" else semigroup_cayley_structure(
                                 spec.get("semigroup"), spec.get("generators"), require_identity=kind == "monoid_cayley"))
            vertices = [{"id": "v" + str(index), "label": label} for index, label in enumerate(labels)]
            edges = [{"id": "e" + str(index), "from": "v" + str(left), "to": "v" + str(right),
                      "direction": "forward", "edge_label": label}
                     for index, (left, right, label) in enumerate(pairs)]
            return _document(_title(spec), True, False, vertices, edges), kind
        if kind == "finite_subgroup_lattice":
            labels, pairs = subgroup_structure(spec.get("group"))
        elif kind == "finite_ideal_lattice":
            labels, pairs = ideal_structure(spec.get("ring"))
        elif kind == "finite_zero_divisor_graph":
            labels, pairs = zero_divisor_structure(spec.get("ring"))
        elif kind == "standard_lattice":
            labels, pairs = standard_lattice_structure(spec.get("lattice"))
        else:
            raise AlgebraStructureError("unsupported structure")
    except AlgebraStructureError as error:
        raise MathDiagramError("invalid_finite_algebra", "有限代数结构无效或超过支持规模，请检查群、环及生成元的完整定义。", status=422) from error
    vertices = [{"id": "v" + str(index), "label": label} for index, label in enumerate(labels)]
    if kind == "finite_zero_divisor_graph":
        edges = [{"id": "e" + str(index), "from": "v" + str(left), "to": "v" + str(right), "direction": "undirected"}
                 for index, (left, right) in enumerate(pairs)]
        return _document(_title(spec), False, False, vertices, edges), kind
    return _build_hasse({"title": _title(spec), "vertices": vertices,
                         "order_relations": [["v" + str(left), "v" + str(right)] for left, right in pairs]}, require_lattice=True)


def _build_relation(spec):
    rows = spec.get("vertices")
    raw_ids = [row.get("id") if isinstance(row, dict) else None for row in rows] if isinstance(rows, list) else []
    if (not raw_ids or any(not isinstance(item, str) or not item or len(item) > 32 or any(ord(char) < 32 for char in item) for item in raw_ids)
            or len(set(raw_ids)) != len(raw_ids)):
        raise MathDiagramError("invalid_math_diagram_vertex_id", "图形顶点编号重复或格式无效。", status=502)
    # A relation element such as "1" is a mathematical identifier, while the
    # editor requires letter-prefixed internal IDs. Reindex references together
    # instead of changing element labels or rejecting otherwise exact data.
    reindex = any(not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,31}", item) for item in raw_ids)
    identities = {item: "r" + str(index) if reindex else item for index, item in enumerate(raw_ids)}
    vertices, ids = _vertices({**spec, "vertices": [{**row, "id": identities[row["id"]]} for row in rows]})
    pairs, closure = spec.get("relation_pairs"), spec.get("relation_closure", "none")
    if (not isinstance(pairs, list) or len(pairs) > 2000
            or not isinstance(closure, str) or closure not in {"none", "reflexive", "symmetric", "transitive", "reflexive_transitive", "equivalence"}):
        raise MathDiagramError("invalid_finite_relation", "有限关系的元素、关系对或闭包类型无效。", status=422)
    relation = set()
    for pair in pairs:
        if not isinstance(pair, list) or len(pair) != 2 or any(not isinstance(item, str) or item not in identities for item in pair):
            raise MathDiagramError("invalid_finite_relation", "有限关系的元素、关系对或闭包类型无效。", status=422)
        relation.add(tuple(identities[item] for item in pair))
    if closure in {"symmetric", "equivalence"}:
        relation |= {(right, left) for left, right in relation}
    if closure in {"reflexive", "reflexive_transitive", "equivalence"}:
        relation |= {(item, item) for item in ids}
    if closure in {"transitive", "reflexive_transitive", "equivalence"}:
        graph = nx.DiGraph()
        graph.add_nodes_from(ids)
        graph.add_edges_from(relation)
        relation = set(nx.transitive_closure(graph, reflexive=False).edges())
    edges = [{"id": "e" + str(index), "from": left, "to": right, "direction": "forward"}
             for index, (left, right) in enumerate(sorted(relation))]
    return _document(_title(spec), True, False, vertices, edges), "relation_graph"


def _build_rooted_tree(spec):
    document, _ = _build_graph({**spec, "graph_family": "general"})
    graph = document["graphs"][0]
    root = spec.get("root")
    ids = {vertex["id"] for vertex in graph["vertices"]}
    structure = nx.DiGraph() if graph["directed"] else nx.Graph()
    structure.add_nodes_from(ids)
    structure.add_edges_from((edge["from"], edge["to"]) for edge in graph["edges"])
    valid = isinstance(root, str) and root in ids and len(graph["edges"]) == len(ids) - 1
    if graph["directed"]:
        valid = valid and nx.is_arborescence(structure) and structure.in_degree(root) == 0
    else:
        valid = valid and nx.is_tree(structure)
    if not valid:
        raise MathDiagramError("invalid_rooted_tree", "根树必须有明确的根，且每个其他节点有唯一父节点。", status=422)
    if not graph["directed"]:
        by_pair = {frozenset((edge["from"], edge["to"])): edge for edge in graph["edges"]}
        graph["edges"] = [{**by_pair[frozenset((left, right))], "from": left, "to": right, "direction": "forward"}
                          for left, right in nx.bfs_edges(structure, root)]
    graph["directed"] = True
    return document, "rooted_tree"


_DISCRETE_KINDS = {"standard_graph", "full_mary_tree", "huffman_tree", "factor_tree", "choice_tree", "recursion_tree", "word_transition_graph"}


def _build_discrete_structure(spec):
    try:
        directed, vertices, edges, kind = (construct_logic_tree(spec.get("expression")) if spec.get("kind") == "logic_tree"
                                           else construct_discrete_structure(spec.get("kind"), spec.get("structure")))
    except DiscreteStructureError as error:
        raise MathDiagramError("invalid_discrete_structure", "离散结构的参数无效、定义不完整或超过支持规模。", status=422) from error
    return _document(_title(spec), directed, False, vertices, edges), kind


def build_document(spec, *, language="zh-CN"):
    kind = spec.get("kind")
    if kind == "unsupported":
        reason = str(spec.get("reason") or "").strip()
        message = (reason[:300] if reason and language != "en"
                   else "该数学结构暂不支持自动生成。")
        raise MathDiagramError("unsupported_math_diagram", message, status=422)
    if kind == "graph":
        return _build_graph(spec)
    if kind in _DISCRETE_KINDS or kind == "logic_tree":
        return _build_discrete_structure(spec)
    if kind == "relation_graph":
        return _build_relation(spec)
    if kind == "rooted_tree":
        return _build_rooted_tree(spec)
    if kind == "hasse":
        return _build_hasse(spec)
    if kind == "lattice":
        return _build_hasse(spec, require_lattice=True)
    if kind in {"finite_group_cayley", "semigroup_cayley", "monoid_cayley", "finite_subgroup_lattice", "finite_ideal_lattice", "finite_zero_divisor_graph", "standard_lattice"}:
        return _build_finite_algebra(spec)
    if kind == "cyclic_cayley":
        return _build_cyclic_cayley(spec)
    if kind in ("cyclic_subgroup_lattice", "ideal_lattice_zn"):
        return _build_cyclic_lattice(spec, kind)
    if kind == "zero_divisor_graph":
        return _build_zero_divisor_graph(spec)
    raise MathDiagramError("unsupported_math_diagram", "该数学结构暂不支持自动生成。", status=422)


_REQUEST_COUNT = r"(?:[0-9]+|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])"
_REQUEST_FAMILIES = {
    "完全图": "complete", "complete graph": "complete",
    "树": "tree", "tree": "tree", "路径": "path", "path": "path",
    "回路": "cycle", "环": "cycle", "循环图": "cycle", "cycle": "cycle",
}
_REQUEST_ZN = r"Z\s*_?\s*(?:\{\s*([0-9]+)\s*\}|([0-9]+))"


def _request_count(value):
    if value.isascii() and value.isdecimal():
        return int(value)
    digits = {char: index for index, char in enumerate("零一二三四五六七八九")}
    digits["两"] = 2
    if "十" in value:
        tens, units = value.split("十")
        return digits.get(tens, 1) * 10 + digits.get(units, 0)
    return digits[value]


def _require_discrete_scope(requirement, *, require_indicator=True):
    """A conservative preflight supplements the model's restricted schema.

    In particular a model must not satisfy a request for a sine curve or an
    illustration by returning an otherwise valid, unrelated general graph.
    Explicit adjacency/finite relation requests need no course topic name.
    """
    text = unicodedata.normalize("NFKC", requirement)
    english_exclusion = r"(?:functions?(?:\s+(?:graphs?|diagrams?))?|mappings?|tables?|Venn(?:\s+diagrams?)?)"
    text = re.sub(r"(?<![A-Za-z])(?:no|without|exclude|excluding)\s+" + english_exclusion
                  + r"(?:\s*(?:,|or|and)\s*" + english_exclusion + r")*", "", text, flags=re.I)
    chinese_exclusion = r"(?:函数(?:图(?:像|象)?)?|映射(?:图)?|表格|运算表|真值表|韦恩图|文氏图)"
    text = re.sub(r"(?:不要|不需要|无需|排除)\s*" + chinese_exclusion
                  + r"(?:\s*(?:、|，|,|和|或|以及)\s*" + chinese_exclusion + r")*", "", text)
    # Scope follows the requested output: an algebra operation table can still
    # define a group or ring without becoming the generated diagram itself.
    subject = re.sub(
        r"(?:不要|不需要|无需|不画|不绘制|排除|不包含|do not|don't|without|exclude|excluding)\s*"
        r"(?:任何|全部|所有|any|all)?\s*"
        r"(?:函数(?:图(?:像|象)?)?|映射(?:图)?|表格|运算表|真值表|韦恩图|文氏图|"
        r"Venn(?:\s+diagrams?)?|functions?(?:\s+diagrams?)?|mappings?|tables?)",
        "", text, flags=re.I,
    )
    excluded_function = re.search(r"函数|映射|(?<![A-Za-z])(?:functions?|mappings?)(?![A-Za-z])|(?<![A-Za-z])[fg]\s*\(\s*x\s*\)", subject, flags=re.I)
    excluded_venn = re.search(r"韦恩|文氏|Venn", subject, flags=re.I)
    table_pattern = r"(?:表格|运算表|真值表|乘法表|加法表|凯莱表|邻接矩阵|关联矩阵|关系矩阵|(?<![A-Za-z])(?:tables?|matrices|matrix)(?![A-Za-z]))"
    table_subject = re.sub(r"\bmatrix\s+rings?\b", "algebraic ring", subject, flags=re.I)
    mentions_table = re.search(table_pattern, table_subject, flags=re.I)
    table_as_definition = (mentions_table and re.search(r"根据|给定|已知|下列|以下|使用|利用|基于|\b(?:from|given|using|based on)\b", subject, flags=re.I)
                           and re.search(r"Cayley|凯莱图|子群格|理想格|零因子图|半群|幺半群|有向图|无向图|关系图|根树|\b(?:graph|tree|relation|subgroup lattice|ideal lattice|semigroup|monoid)\b", subject, flags=re.I))
    explicit_table_output = False
    for match in re.finditer(r"(?=((?:画出?|绘制|生成|显示|输出|展示|附上|附带|\b(?:draw|generate|render|show|display|include)\b)[^，。；\n]{0,80}" + table_pattern + r"))", subject, flags=re.I):
        if not re.search(r"根据|给定|已知|下列|以下|使用|利用|基于|\b(?:from|given|using|based on)\b", match[1], flags=re.I):
            explicit_table_output = True
    if excluded_function or excluded_venn or mentions_table and (not table_as_definition or explicit_table_output):
        raise MathDiagramError("excluded_math_diagram", "函数、映射、表格和韦恩图不在AI生成范围内。", status=422)
    continuous = re.search(
        r"正弦|余弦|正切|抛物线|双曲线|椭圆|函数曲线|函数图像|函数图象|三维曲面|"
        r"积分曲线|微分方程|太阳系|星系|风景|肖像|头像|流程图|组织架构图|"
        r"柱状图|折线图|饼图|散点图|"
        r"(?<![A-Za-z])(?:sin|cos|tan|log|exp)\s*\(|"
        r"\b(?:sine|cosine|tangent|parabola|hyperbola|ellipse|solar system|portrait|landscape|flowchart|"
        r"organizational chart|bar chart|pie chart|scatter plot|surface plot)\b|"
        r"\by\s*=\s*(?:sin|cos|tan|log|exp|e\s*\^|x\s*(?:\^|\*\*))|"
        r"\b(?:plot|graph)\s+(?:(?:the\s+)?(?:function|curve)\s+)?(?:of\s+)?"
        r"(?:[fg]\s*\(\s*x\s*\)|x\s*(?:\^|\*\*)|(?:sin|cos|tan|log|exp)\s*\()", text, flags=re.I,
    )
    formula = re.search(r"\b(?:y|[fg]\s*\(\s*x\s*\))\s*=", text, flags=re.I)
    if continuous or formula:
        raise MathDiagramError("outside_discrete_math_scope", "AI生成仅支持离散数学中的有限结构图，请描述具体的图、关系、群、格或环。", status=422)
    if not require_indicator:
        return
    indicators = re.search(
        r"图论|顶点|节点|边集|邻接|无向|有向|带权|二部|二分|完全图|生成树|路径|回路|环图|"
        r"简单图|多重图|正则图|连通图|平面图|彼得森|星图|轮图|欧拉图|欧拉回路|欧拉路径|哈密尔顿|"
        r"拓扑排序|图匹配|图着色|图染色|图同构|(?:[0-9一二两三四五六七八九十]+阶)?树(?=图|$|[，。,.!！\s])|"
        r"[KCPQSVWDBMN]\s*_?\s*\{?[0-9]|Z\s*_?\s*\{?[0-9]|[点边].*[点边]|"
        r"偏序|哈斯|格|子群|循环群|二面体|四元数|对称群|群的|群.*(?:图|格)|环.*(?:图|格)|"
        r"理想|零因子|凯莱|Cayley|布尔|关系|集合|二叉树|决策树|根树|叉树|选择树|计数树|"
        r"哈夫曼|霍夫曼|Huffman|素因数|因数分解树|质因数|递归|调用树|状态转移|禁用子串|禁词|半群|幺半群|命题|逻辑|表达式|语法树|解析树|∧|∨|⊕|↔|"
        r"\b(?:graph|tree|path|cycle|vertices|vertex|nodes?|edges?|adjacency|poset|hasse|"
        r"lattice|group|ring|field|ideal|divisor|relation|boolean|set|Huffman|factorization|factorisation|recursion|recursive|"
        r"semigroup|monoid|transition|counting|choice|rooted|hypercube|Petersen|logic|expression|syntax)\b|"
        r"(?:[A-Za-z0-9]+\s*(?:->|→|--|↦)\s*[A-Za-z0-9]+)", text, flags=re.I,
    )
    if not indicators:
        raise MathDiagramError("outside_discrete_math_scope", "AI生成仅支持离散数学中的有限结构图，请描述具体的图、关系、群、格或环。", status=422)


def _explicit_algebra_constraints(text):
    # Exact named requests only: no guessing a group from a substring in a
    # comparison, modified lattice, or a larger application problem.
    field = r"F\s*_?\s*\{?([0-9]+)\}?"
    for chinese, english, kind in (("理想格", "ideal lattice", "finite_ideal_lattice"),
                                   ("零因子图", "zero.divisor graph", "finite_zero_divisor_graph")):
        match = re.fullmatch(rf"(?:(?:有限域|域|field)\s*)?{field}\s*的?\s*{chinese}", text, flags=re.I)
        if not match:
            match = re.fullmatch(rf"{english}\s+of\s+(?:the\s+)?(?:finite field\s+|field\s+)?{field}", text, flags=re.I)
        if match:
            return {"kind": kind, "ring": {"family": "finite_field", "parameter": int(match[1])}}
    group_names = (
        (r"(?:(?:对称群|群|symmetric group|group)\s*)?S\s*_?\s*\{?([0-9]+)\}?", "symmetric"),
        (r"(?:(?:二面体群|群|dihedral group|group)\s*)?D\s*_?\s*\{?([0-9]+)\}?", "dihedral"),
        (r"(?:(?:Klein|克莱因)\s*四元群\s*|四元群\s*|(?:Klein group|group)\s*)?V\s*_?\s*\{?4\}?", "klein"),
        (r"(?:(?:四元数群|群|quaternion group|group)\s*)?Q\s*_?\s*\{?8\}?", "quaternion"),
    )
    for pattern, family in group_names:
        for suffix, kind in ((r"子群格", "finite_subgroup_lattice"), (r"(?:Cayley\s*图|凯莱图)", "finite_group_cayley")):
            match = re.fullmatch(rf"{pattern}\s*的?\s*{suffix}", text, flags=re.I)
            if not match:
                english_suffix = "subgroup lattice" if kind == "finite_subgroup_lattice" else "cayley graph"
                match = re.fullmatch(rf"{english_suffix}\s+of\s+(?:the\s+)?(?:group\s+)?{pattern}", text, flags=re.I)
            if match:
                descriptor = {"family": family}
                if family in ("symmetric", "dihedral"):
                    descriptor["parameter"] = int(match[1])
                return {"kind": kind, "group": descriptor}
    product = r"Z\s*_?\s*\{?([0-9]+)\}?\s*(?:×|x|\\times)\s*Z\s*_?\s*\{?([0-9]+)\}?"
    for suffix, english, kind, key, family in (
        ("子群格", "subgroup lattice", "finite_subgroup_lattice", "group", "product_cyclic"),
        (r"(?:Cayley\s*图|凯莱图)", "cayley graph", "finite_group_cayley", "group", "product_cyclic"),
        ("理想格", "ideal lattice", "finite_ideal_lattice", "ring", "product_zn"),
        ("零因子图", r"zero[- ]divisor graph", "finite_zero_divisor_graph", "ring", "product_zn"),
    ):
        match = re.fullmatch(rf"(?:(?:群|环|交换环)\s*)?{product}\s*的?\s*{suffix}", text, flags=re.I)
        if not match:
            match = re.fullmatch(rf"{english}\s+of\s+(?:the\s+)?(?:(?:group|ring)\s+)?{product}", text, flags=re.I)
        if match:
            return {"kind": kind, key: {"family": family, "moduli": [int(match[1]), int(match[2])]}}
    match = re.fullmatch(r"(?:布尔格\s*)?B\s*_?\s*\{?([0-9]+)\}?(?:\s*的?\s*(?:哈斯图|Hasse\s*图))?", text, flags=re.I)
    if not match:
        match = re.fullmatch(r"(?:hasse diagram of (?:the )?)?boolean lattice B\s*_?\s*\{?([0-9]+)\}?", text, flags=re.I)
    if match:
        return {"kind": "standard_lattice", "lattice": {"family": "boolean", "parameter": int(match[1])}}
    for name, family in (("M3", "diamond"), ("N5", "pentagon")):
        if re.fullmatch(rf"(?:格\s*)?{name[0]}\s*_?\s*\{{?{name[1]}\}}?(?:\s*的?\s*(?:哈斯图|Hasse\s*图))?", text, flags=re.I):
            return {"kind": "standard_lattice", "lattice": {"family": family}}
    match = re.fullmatch(r"([0-9]+)\s*的?\s*(?:正因子|因子|约数)(?:整除)?格(?:的哈斯图)?", text)
    if not match:
        match = re.fullmatch(r"divisor lattice of\s+([0-9]+)", text, flags=re.I)
    if match:
        return {"kind": "standard_lattice", "lattice": {"family": "divisors", "parameter": int(match[1])}}
    return None


def _explicit_requirement_constraints(requirement):
    """Recognize only complete, simple requests, never keywords in free text.

    Full matches intentionally exclude edits, negations, comparisons and requests
    for several structures. Unrecognized wording still receives normal model
    schema/structure validation; it is not assigned an inferred constraint.
    """
    text = unicodedata.normalize("NFKC", requirement).strip()
    text = text.replace("$", "").replace(r"\(", "").replace(r"\)", "")
    text = re.sub(r"\s+", " ", text).strip(" .!。!！?？")
    text = drawing_subject(text) or text
    text = re.sub(r"^(?:一个|一幅|一张|一棵|一条)\s*", "", text)
    text = re.sub(r"^(?:an?|the)\s+", "", text, flags=re.I)
    algebra = _explicit_algebra_constraints(text)
    if algebra is not None:
        return algebra
    if re.fullmatch(r"(?:彼得森图|Petersen(?:\s+graph)?)", text, flags=re.I):
        return {"kind": "standard_graph", "structure": {"family": "petersen"}}
    match = re.fullmatch(r"(?:(?:超立方体|超立方图|hypercube(?:\s+graph)?)\s*)?Q\s*_?\s*\{?([0-9]+)\}?", text, flags=re.I)
    if match:
        return {"kind": "standard_graph", "structure": {"family": "hypercube", "dimension": int(match[1])}}
    match = re.fullmatch(r"(?:([0-9]+)\s*维(?:的)?(?:超立方体|超立方图)|([0-9]+)[ -]dimensional\s+hypercube(?:\s+graph)?)", text, flags=re.I)
    if match:
        return {"kind": "standard_graph", "structure": {"family": "hypercube", "dimension": int(match[1] or match[2])}}
    for notation, family, offset, names in (
        ("C", "cycle", 0, r"循环图|环图|cycle(?:\s+graph)?"),
        ("P", "path", 0, r"路径图|path(?:\s+graph)?"),
        ("S", "star", 1, r"星图|star(?:\s+graph)?"),
        ("W", "wheel", 1, r"轮图|wheel(?:\s+graph)?"),
    ):
        match = re.fullmatch(rf"(?:(?:{names})\s*)?{notation}\s*_?\s*\{{?([0-9]+)\}}?", text, flags=re.I)
        if match:
            return {"kind": "standard_graph", "structure": {"family": family, "order": int(match[1]) + offset}}
    match = re.fullmatch(rf"(?:有|具有|含有|含)?\s*({_REQUEST_COUNT})\s*个?\s*顶点\s*的?\s*(星图|轮图|路径图|环图)", text)
    if match:
        return {"kind": "standard_graph", "structure": {"family": {"星图": "star", "轮图": "wheel", "路径图": "path", "环图": "cycle"}[match[2]], "order": _request_count(match[1])}}

    # Standard K_n and K_{m,n}; prefixes must agree with the notation.
    match = re.fullmatch(
        r"(?:(完全图|完全二部图|完全二分图|complete graph|complete bipartite graph)\s*)?"
        r"K\s*_?\s*(\{\s*[0-9]+\s*(?:,\s*[0-9]+\s*)?\}|[0-9]+\s*(?:,\s*[0-9]+)?)",
        text, flags=re.I,
    )
    if match:
        parts = tuple(int(part.strip()) for part in match[2].strip("{} ").split(","))
        prefix = (match[1] or "").lower()
        if len(parts) == 1 and prefix not in {"完全二部图", "完全二分图", "complete bipartite graph"}:
            return {"kind": "graph", "family": "complete", "vertices": parts[0]}
        if len(parts) == 2 and prefix not in {"完全图", "complete graph"}:
            return {"kind": "graph", "family": "complete_bipartite", "vertices": sum(parts), "parts": parts}
        return None

    match = re.fullmatch(
        rf"(?:有|具有|含有|含)?\s*({_REQUEST_COUNT})\s*个?\s*顶点\s*的?\s*(完全图|树|路径|回路|环|循环图)", text,
    )
    if match:
        return {"kind": "graph", "family": _REQUEST_FAMILIES[match[2]], "vertices": _request_count(match[1])}
    match = re.fullmatch(r"(complete graph|tree|path|cycle)\s+(?:on|with|having)\s+([0-9]+)\s+(?:vertices|nodes)", text, flags=re.I)
    if match:
        return {"kind": "graph", "family": _REQUEST_FAMILIES[match[1].lower()], "vertices": int(match[2])}
    match = re.fullmatch(r"([0-9]+)[ -]+(?:vertex|node)\s+(complete graph|tree|path|cycle)", text, flags=re.I)
    if match:
        return {"kind": "graph", "family": _REQUEST_FAMILIES[match[2].lower()], "vertices": int(match[1])}

    for kind, chinese, english, domain in (
        ("cyclic_cayley", r"(?:Cayley\s*图|凯莱图)", r"cayley graph", r"(?:循环群|群)"),
        ("cyclic_subgroup_lattice", "子群格", "subgroup lattice", r"(?:循环群|群)"),
        ("ideal_lattice_zn", "理想格", "ideal lattice", r"(?:交换环|环)"),
        ("zero_divisor_graph", "零因子图", r"zero[- ]divisor graph", r"(?:交换环|环)"),
    ):
        match = re.fullmatch(rf"(?:{domain}\s*)?{_REQUEST_ZN}\s*的?\s*{chinese}", text, flags=re.I)
        if not match:
            english_domain = r"(?:cyclic group|group)" if kind.startswith("cyclic_") else "ring"
            match = re.fullmatch(rf"{english}\s+of\s+(?:the\s+)?(?:{english_domain}\s+)?{_REQUEST_ZN}", text, flags=re.I)
        if match:
            return {"kind": kind, "modulus": int(match[1] or match[2])}
    return None


def _validate_requirement_constraints(requirement, spec, document):
    constraints = _explicit_requirement_constraints(requirement)
    if constraints is None:
        return

    def mismatch():
        raise MathDiagramError(
            "math_diagram_requirement_mismatch",
            "生成的数学图不符合请求中明确指定的结构或参数，请重试。", status=502,
        )

    if constraints["kind"] == "standard_graph":
        if spec["kind"] == "standard_graph":
            supplied = spec.get("structure")
            if not isinstance(supplied, dict) or any(supplied.get(key) != value for key, value in constraints["structure"].items()):
                mismatch()
        elif spec["kind"] == "graph":
            actual = document["graphs"][0]
            expected = _build_discrete_structure({"kind": "standard_graph", "title": "Expected", "structure": constraints["structure"]})[0]["graphs"][0]
            if actual["directed"] or actual["weighted"]:
                mismatch()
            try:
                _validate_graph_family("simple", False, actual["vertices"], actual["edges"])
            except MathDiagramError:
                mismatch()
            def structure_of(graph):
                result = nx.Graph()
                result.add_nodes_from(vertex["id"] for vertex in graph["vertices"])
                result.add_edges_from((edge["from"], edge["to"]) for edge in graph["edges"])
                return result
            if not nx.is_isomorphic(structure_of(actual), structure_of(expected)):
                mismatch()
        else:
            mismatch()
        return

    equivalent = {
        "cyclic_cayley": ("finite_group_cayley", "group", "cyclic"),
        "cyclic_subgroup_lattice": ("finite_subgroup_lattice", "group", "cyclic"),
        "ideal_lattice_zn": ("finite_ideal_lattice", "ring", "zn"),
        "zero_divisor_graph": ("finite_zero_divisor_graph", "ring", "zn"),
    }.get(constraints["kind"])
    if equivalent and spec["kind"] == equivalent[0] and "modulus" in constraints:
        descriptor = spec.get(equivalent[1])
        if not isinstance(descriptor, dict) or descriptor.get("family") != equivalent[2] or descriptor.get("parameter") != constraints["modulus"]:
            mismatch()
        return
    if spec["kind"] != constraints["kind"] and not (constraints["kind"] == "graph" and spec["kind"] == "standard_graph"):
        mismatch()
    for key in ("group", "ring", "lattice"):
        if key in constraints:
            supplied = spec.get(key)
            if not isinstance(supplied, dict) or any(supplied.get(field) != value for field, value in constraints[key].items()):
                mismatch()
            return
    if "modulus" in constraints:
        if spec.get("modulus") != constraints["modulus"]:
            mismatch()
        return
    graph = document["graphs"][0]
    if len(graph["vertices"]) != constraints["vertices"]:
        mismatch()
    try:
        # Check the requested family against actual edges even if the model
        # reports graph_family='general' or another, weaker family.
        _validate_graph_family(constraints["family"], graph["directed"], graph["vertices"], graph["edges"])
    except MathDiagramError:
        mismatch()
    if "parts" in constraints:
        structure = nx.Graph()
        structure.add_nodes_from(vertex["id"] for vertex in graph["vertices"])
        structure.add_edges_from((edge["from"], edge["to"]) for edge in graph["edges"])
        coloring = nx.algorithms.bipartite.color(structure)
        left = sum(color == 0 for color in coloring.values())
        if sorted((left, len(coloring) - left)) != sorted(constraints["parts"]):
            mismatch()


def _normalize_model_vertex_ids(spec):
    rows = spec.get("vertices")
    if not isinstance(rows, list) or not rows:
        return spec
    ids = [row["id"] for row in rows]
    if len(set(ids)) != len(ids) or any(any(ord(char) < 32 for char in item) for item in ids):
        raise MathDiagramError("invalid_math_diagram_vertex_id", "图形顶点编号重复或格式无效。", status=502)
    if all(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,31}", item) for item in ids):
        return spec
    identities = {item: "v" + str(index) for index, item in enumerate(ids)}
    def reference(item):
        if item not in identities:
            raise MathDiagramError("invalid_math_diagram_endpoint", "边引用了不存在的顶点。", status=502)
        return identities[item]
    normalized = {**spec, "vertices": [{**row, "id": identities[row["id"]]} for row in rows]}
    if isinstance(spec.get("edges"), list):
        normalized["edges"] = [{**edge, "from": reference(edge["from"]), "to": reference(edge["to"])} for edge in spec["edges"]]
    for field in ("order_relations", "relation_pairs"):
        if isinstance(spec.get(field), list):
            normalized[field] = [[reference(item) for item in pair] for pair in spec[field]]
    if "root" in spec:
        normalized["root"] = reference(spec["root"])
    return normalized


_NAME_TOKENS = {
    "¬": "NOT", "∧": "AND", "∨": "OR", "→": "IMPLIES", "↔": "IFF", "⊕": "XOR",
    "−": "NEG", "-": "NEG", "+": "PLUS", "∞": "INF", "∅": "EMPTY",
    "∈": "IN", "∉": "NOTIN", "×": "X", "⊗": "TIMES", "·": "",
}


def _ascii_name(value, fallback):
    source = unicodedata.normalize("NFKC", str(value or ""))
    parts = []
    for character in source:
        if character in _NAME_TOKENS:
            parts.append(_NAME_TOKENS[character])
        elif character.isascii() and character.isalnum():
            parts.append(character)
    return "".join(parts)[:80] or fallback


def _unique_ascii_name(value, fallback, used):
    base = _ascii_name(value, fallback)
    candidate, suffix = base, 2
    while candidate in used:
        candidate = f"{base}{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def _diagram_result(spec, requirement, language, conversational, answer=""):
    document, kind = build_document(spec, language=language)
    for graph_index, graph in enumerate(document["graphs"], 1):
        graph["name"] = _ascii_name(graph.get("name"), f"Graph{graph_index}")
        vertex_names = set()
        for index, vertex in enumerate(graph["vertices"], 1):
            vertex["label"] = _unique_ascii_name(vertex.get("label"), f"V{index}", vertex_names)
        edge_names = set()
        for index, edge in enumerate(graph["edges"], 1):
            annotation = _ascii_name(edge.get("edge_label"), "")
            edge["edge_label"] = _unique_ascii_name(f"e{index}{annotation}", f"e{index}", edge_names)
    _validate_requirement_constraints(requirement, spec, document)
    result = {"ok": True, "kind": kind, "title": document["graphs"][0]["name"], "document": document}
    if conversational:
        result["action"] = "generate"
        if answer:
            result["answer"] = answer
    return result


def _draw_example(category, requirement, language, conversational, explanation=""):
    spec, answer = sample_example(category, language)
    if explanation:
        answer += "\n\n" + explanation
    return _diagram_result(spec, requirement, language, conversational, answer)


def _named_diagram_spec(requirement):
    """Use existing constructors when the requested structure is fully determined."""
    constraints = _explicit_requirement_constraints(requirement)
    if constraints is None:
        return None
    kind = constraints["kind"]
    if kind == "graph":
        family = constraints["family"]
        if family not in ("complete", "complete_bipartite", "cycle", "path", "tree"):
            return None
        structure = {"family": "path" if family == "tree" else family}
        if "parts" in constraints:
            structure["parts"] = list(constraints["parts"])
        else:
            structure["order"] = constraints["vertices"]
        constraints = {"kind": "standard_graph", "structure": structure}
    elif kind == "cyclic_cayley":
        constraints = {**constraints, "generators": [1]}
    elif kind == "finite_group_cayley":
        group = constraints["group"]
        family = group["family"]
        generators = {"klein": ["a", "b"], "dihedral": ["r", "s"], "quaternion": ["i", "j"]}.get(family)
        if family == "symmetric":
            degree = group["parameter"]
            generators = ["(1 2)", "(" + " ".join(str(i) for i in range(1, degree + 1)) + ")"]
            if degree == 2:
                generators = generators[:1]
        if family == "product_cyclic":
            generators = [tuple(1 if i == j else 0 for i in range(len(group["moduli"])))
                          for j in range(len(group["moduli"]))]
            generators = ["(" + ",".join(map(str, item)) + ")" for item in generators]
        if generators is None:
            return None
        constraints = {**constraints, "generators": generators}
    elif kind not in (
        "standard_graph", "standard_lattice", "cyclic_subgroup_lattice", "finite_subgroup_lattice",
        "ideal_lattice_zn", "zero_divisor_graph", "finite_ideal_lattice", "finite_zero_divisor_graph",
    ):
        return None
    title = " ".join((drawing_subject(requirement) or requirement).split()).strip(".。!！?？")
    return {**constraints, "title": title[:80]}


def _guidance_only_request(requirement):
    """Handle explicit read-only clauses while allowing a later draw command."""
    clauses = re.split(r"[，,。；;！!？?\n]+", requirement)
    for clause in reversed(clauses):
        clause = clause.strip()
        if re.match(
            r"^(?:(?:请|麻烦|先)\s*)?(?:(?:只|仅)(?:要|想)?(?:解释|讲解|说明|指导|分析|检查|告诉我)|"
            r"(?:不要|别|不用|无需)(?:(?:帮我|给我)\s*)?(?:画图?|绘制|生成|改图|改画板|动图)(?:了)?\s*$)|"
            r"^(?:(?:please|for now)\s+)?(?:(?:only|just)\s+(?:explain|describe|check|tell me|give me steps)\b|"
            r"(?:don't|do not)\s+(?:draw|change the canvas|modify the canvas)\s*$)",
            clause, flags=re.I,
        ):
            return True
        if re.match(
            r"^(?:(?:算了|还是|直接|那就|请|帮我|给我|再|现在|然后)\s*)*"
            r"(?:画(?!法|板|图指导)|来|绘制|生成|改成|改为|把.+(?:改|删|加|连))|"
            r"^(?:(?:actually|instead|please|now|then)\s+)*(?:draw|generate|create|edit|change)\b",
            clause, flags=re.I,
        ):
            return False
    return False


def _has_existing_drawing(document):
    return isinstance(document, dict) and isinstance(document.get("graphs"), list) and any(
        isinstance(graph, dict) and isinstance(graph.get("vertices"), list) and graph["vertices"]
        for graph in document["graphs"]
    )


def _is_canvas_edit_request(requirement, history, current_document):
    """Route explicit references to an existing canvas through the safe patch editor."""
    if not _has_existing_drawing(current_document):
        return False
    text = unicodedata.normalize("NFKC", str(requirement or "")).strip()
    starts_new_graph = re.search(
        r"^(?:(?:请|帮我|给我|现在|我想(?:要)?|再|能不能|可以|麻烦|请你)\s*)*"
        r"(?:在(?:当前)?画板(?:里|中|上)?[,，、\s]*)?"
        r"(?:再)?(?:新建|添加|新增|创建|画|绘制|生成|构造|create|add|append|draw|generate)\s*"
        r"(?:一个|一张|一幅|另一个|新的|新)?\s*(?:图|图形|数学图|子图|完全图|有向图|无向图|简单图|带权图|环图|树图|二部图|哈斯图|关系图|凯莱图|格图|graph|diagram)",
        text, flags=re.I,
    )
    if starts_new_graph:
        return False
    explicit_edit = re.search(
        r"修改|改动|改一下|调整|改成|改为|换成|替换|设为|变成|涂成|染成|标成|调成|添加|增加|新增|删除|移除|去掉|"
        r"连接|连上|断开|反向|交换|移动|挪动|保留|缩放|放大|缩小|着色|上色|"
        r"重新排列|重新布局|改线|直线|虚线|点线|加粗|变细|"
        r"edit|modify|change|update|add|remove|delete|connect|disconnect|reverse|move|"
        r"rearrange|preserve|keep|make .* (?:directed|undirected|red|blue|green|purple|orange|gray)",
        text, flags=re.I,
    )
    if explicit_edit:
        refers_to_other_prior_graph = re.search(
            r"之前提过|刚才提过|前面提到|上面提到|previously mentioned|mentioned earlier",
            text, flags=re.I,
        )
        anchors_current_canvas = re.search(
            r"当前|这个|这张|原图|现有|当前画板|当前图|此图|this graph|current canvas|existing graph",
            text, flags=re.I,
        )
        if refers_to_other_prior_graph and not anchors_current_canvas:
            return False
        return True
    starts_new = re.search(
        r"^(?:请|帮我|给我|现在)?\s*(?:新建|另画|再画一个|再生成一个|生成一个新|画一个新|"
        r"绘制一个新|create a new|draw a new|generate a new|another new)",
        text, flags=re.I,
    )
    if starts_new:
        return False
    contextual = re.fullmatch(
        r"(?:继续|继续修改|继续调整|照刚才说的改|按刚才的修改|按这个方案修改|"
        r"就按你说的改|可以，修改吧|好的，修改吧|go ahead|continue editing|apply that)",
        text, flags=re.I,
    )
    if contextual:
        recent = [row.get("content", "") for row in history[-8:] if row.get("role") in ("user", "assistant")]
        return any(re.search(
            r"修改|调整|改成|改为|添加|增加|删除|移除|连接|颜色|线型|顶点|边|"
            r"edit|modify|change|add|remove|delete",
            value, flags=re.I,
        ) for value in recent)
    return False


def _is_read_only_drawing_request(requirement, current_document):
    if not _has_existing_drawing(current_document):
        return False
    text = unicodedata.normalize("NFKC", str(requirement or "")).strip()
    if re.search(
        r"修改|改动|改一下|调整|改成|改为|换成|替换|设为|变成|涂成|染成|标成|调成|添加|增加|新增|删除|移除|去掉|"
        r"连接|连上|断开|反向|交换|移动|着色|上色|重新布局|"
        r"edit|modify|change|update|add|remove|delete|connect|move|rearrange",
        text, flags=re.I,
    ):
        return False
    if re.search(r"新建|另画|再画一个|再生成一个|生成一个|画一个|绘制一个|create|draw|generate", text, flags=re.I):
        return False
    return bool(re.search(
        r"解释|讲解|说明|分析|检查|判断|描述|怎么画|如何画|有什么问题|是否正确|"
        r"explain|describe|analy[sz]e|check|inspect|how does|what is",
        text, flags=re.I,
    ) or re.search(
        r"这个图|当前图|这张图|当前画板|图中|图里|它(?:是|有|包含|的)|是什么|属于什么|什么类型|哪种图|有几个|多少|哪些|哪个|哪一个|"
        r"是否|是不是|有没有|有无|存在|度数|连通分量|最短路径|顶点数|边数|"
        r"\bhow many\b|\bhow much\b|\bwhich\b|\bis it\b|\bdoes it\b|\bare there\b|"
        r"\bdegree\b|\bconnected component\b|\bshortest path\b",
        text, flags=re.I,
    ))


def _local_drawing(requirement, history, language, conversational):
    _require_discrete_scope(requirement, require_indicator=False)
    spec = _named_diagram_spec(requirement)
    if spec is not None:
        return _diagram_result(spec, requirement, language, conversational)
    category = example_type(requirement, independent=True) or repeated_example_type(requirement, history)
    if category is not None:
        return _draw_example(category, requirement, language, conversational)
    return None


def generate_diagram(payload, *, completion=None, conversational=False):
    """Use exact local constructors, with a semantic assistant for other turns."""
    language = normalize_language(payload.get("language") if isinstance(payload, dict) else None)
    try:
        requirement, language, history, current_document, current_graph_id = _normalize_request(payload)
        answer = localized(
            "请补充要画的结构类型或具体参数，也可以说出图、群、环或格的名称让我选一个例子。",
            "Specify the structure type or its parameters, or name a graph, group, ring or lattice and ask for an example.",
            language,
        )
        if not conversational:
            result = _local_drawing(requirement, history, language, False)
            if result is not None:
                return result
            _require_discrete_scope(requirement)
            raise MathDiagramError("drawing_request_needs_definition", answer, status=422)

        from drawing_guidance import DrawingGuidanceError, guide_drawing
        from drawing_edit import DrawingEditError, edit_drawing
        document = current_document if current_document is not None else _document("Drawing", False, False, [], [])
        # A graph-only response completes the immediately preceding question.
        # Never replay a command containing its own unresolved graph reference.
        if (len(history) >= 2 and history[-1].get("action") == "clarification"
                and history[-1]["role"] == "assistant" and history[-1]["content"] == graph_clarification(language)
                and history[-2]["role"] == "user"
                and re.fullmatch(r"(?:第[一二三四五六七八九十两\d]+[张幅个]图?|图\d+|G\d+|[左右]边那[张幅个]图?)[。!！ ]*", requirement, re.I)):
            previous = history[-2]["content"]
            targets = drawing_targets(document, requirement, None, history)
            if len(targets) == 1 and not re.search(r"图|[张幅]|G\d+|删除|移除|删掉|remove|delete|graph", previous, re.I):
                current_graph_id = targets[0]
                requirement = previous
        guidance_payload = {
            "document": document, "requirement": requirement, "history": payload.get("history"), "language": language,
            "selected_graph_id": current_graph_id,
        }
        def guidance():
            result = guide_drawing(guidance_payload, completion=completion)
            reply = {"ok": True, "action": result.get("action", "guidance"), "answer": result["answer"]}
            if current_document and 'target_graph_id' in result:
                reply["target_graph_id"] = result["target_graph_id"]
            return reply

        overview = example_type_list(requirement, language)
        if overview is not None:
            return {"ok": True, "action": "guidance", "answer": overview}
        try:
            if _guidance_only_request(requirement):
                if not re.search(r"解释|讲解|讲讲|说明|指导|分析|检查|告诉|说说|画法|\b(?:explain|describe|check|tell|steps|how|why)\b", requirement, flags=re.I):
                    return {"ok": True, "action": "guidance",
                            "answer": localized("已保留当前画板。", "The current drawing is preserved.", language)}
                return guidance()

            # Questions about editing must never authorize a patch.
            asks_how = re.search(
                r"如果|假如|为什么|会不会|能否解释|怎样|怎么|如何|会发生什么|有什么影响|是否可以|应该怎么|会怎样|会怎么样|"
                r"只(?:说|讲|分析|解释)|不要(?:直接)?(?:修改|动|改)|\b(?:how (?:do|can|should) I|what if|do not edit)\b",
                requirement, re.I)
            if (asks_how and _has_existing_drawing(document)) or _is_read_only_drawing_request(requirement, document):
                return guidance()
            if re.fullmatch(r"(?:再(?:来|画|生成)(?:一[个幅张]|个)|another one)[吧。！! ]*", requirement, re.I):
                for i in range(len(history) - 1, 0, -1):
                    row = history[i]
                    if row.get("action") != "generated" or (current_graph_id and row.get("graph_id") != current_graph_id):
                        continue
                    origin = history[i-1]
                    if origin["role"] == "user" and origin.get("graph_id") == row.get("graph_id"):
                        result = _local_drawing(origin["content"], [], language, True)
                        if result is not None:
                            return result
                if current_graph_id:
                    return {"ok": True, "action": "clarification", "answer": answer}
            new_request = drawing_subject(requirement) is not None or re.search(
                r"^(?:(?:请|帮我|给我|麻烦|再|我想|随便|你能|能不能|可以)\s*)*(?:画(?!板|法)|来一?[个张幅]|绘制|生成|新建|构造|draw\b|generate\b|create\b)",
                requirement, re.I)
            editing = _is_canvas_edit_request(requirement, history, document)
            if not editing or new_request:
                try:
                    result = _local_drawing(requirement, history, language, True)
                except MathDiagramError as error:
                    if error.code != "excluded_math_diagram":
                        raise
                    # A requested unsupported drawing must not be silently
                    # replaced with an unrelated graph by semantic routing.
                    if drawing_subject(requirement) is not None:
                        raise
                    result = None
                if result is not None:
                    return result
                if new_request:
                    return {"ok": True, "action": "clarification", "answer": answer}
            return edit_drawing(requirement, language, payload.get("history") or [], document,
                                selected_graph_id=current_graph_id, completion=completion)
        except (DrawingEditError, DrawingGuidanceError) as error:
            raise MathDiagramError(error.code, error.message, status=error.status) from error
    except MathDiagramError as error:
        raise _localize_error(error, language)
