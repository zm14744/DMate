"""Small examples for the diagram types DMate can construct and validate."""
from __future__ import annotations

from itertools import combinations, permutations
import random
import re
import unicodedata

from server_i18n import localized


# The first alias in each language is the name shown in the type list.
_NAMES = {
    "graph": ("图|图形|图论图|普通图", "graph|diagram"),
    "simple": ("简单图|无向图|简单无向图", "simple graph|undirected graph"),
    "directed": ("有向图", "directed graph|digraph"),
    "weighted": ("带权图|加权图|带权无向图", "weighted graph"),
    "weighted_directed": ("带权有向图|有向带权图|加权有向图", "weighted directed graph"),
    "dag": ("有向无环图", "directed acyclic graph|dag"),
    "complete": ("完全图", "complete graph"),
    "bipartite": ("二部图|二分图", "bipartite graph"),
    "complete_bipartite": ("完全二部图|完全二分图", "complete bipartite graph"),
    "complete_multipartite": ("完全多部图|完全多分图", "complete multipartite graph"),
    "regular": ("正则图", "regular graph"),
    "connected": ("连通图", "connected graph"),
    "multigraph": ("多重图|重图", "multigraph"),
    "eulerian": ("欧拉图|欧拉回路图", "eulerian graph|euler graph"),
    "hamiltonian": ("哈密顿图|哈密尔顿图", "hamiltonian graph"),
    "path": ("路径图|路径", "path graph|path"),
    "cycle": ("环图|循环图|回路图|回路", "cycle graph|cycle"),
    "star": ("星图", "star graph"),
    "wheel": ("轮图", "wheel graph"),
    "hypercube": ("超立方图|超立方体", "hypercube graph|hypercube"),
    "petersen": ("彼得森图|佩特森图", "petersen graph|petersen"),
    "tree": ("树|树图|根树|有根树", "tree|rooted tree"),
    "forest": ("森林|森林图", "forest graph|forest"),
    "binary_tree": ("二叉树|满二叉树|完美二叉树", "binary tree|full binary tree|perfect binary tree"),
    "ternary_tree": ("三叉树|满三叉树|完美三叉树", "ternary tree|perfect ternary tree"),
    "huffman_tree": ("哈夫曼树|霍夫曼树", "huffman tree"),
    "factor_tree": ("因数分解树|素因数分解树", "factor tree|factorization tree"),
    "choice_tree": ("选择树|计数树|决策树", "choice tree|counting tree"),
    "recursion_tree": ("递归树|递归调用树", "recursion tree|recursive call tree"),
    "logic_tree": ("逻辑语法树|命题语法树|命题逻辑语法树", "logic syntax tree|logic tree"),
    "relation": ("关系图|二元关系图|二元关系|关系", "relation graph|binary relation"),
    "equivalence": ("等价关系图|等价关系", "equivalence relation graph|equivalence relation"),
    "hasse": ("哈斯图|哈塞图|偏序图|有限偏序集|偏序集", "hasse diagram|hasse graph|poset|partial order"),
    "lattice": ("格|有限格|格图", "lattice|finite lattice"),
    "boolean": ("布尔格", "boolean lattice"),
    "divisors": ("整除格|因子整除格", "divisor lattice|divisibility lattice"),
    "diamond": ("菱形格|钻石格", "diamond lattice"),
    "pentagon": ("五角格", "pentagon lattice"),
    "group": ("群|有限群|群的凯莱图|群的Cayley图|凯莱图|Cayley图", "group|finite group|cayley graph|group cayley graph"),
    "cyclic_group": ("循环群|循环群的凯莱图", "cyclic group|cyclic group cayley graph"),
    "klein": ("克莱因四元群|克莱因群", "klein four-group|klein group"),
    "dihedral": ("二面体群", "dihedral group"),
    "symmetric": ("对称群", "symmetric group"),
    "quaternion": ("四元数群", "quaternion group"),
    "subgroup_lattice": ("子群格|群的子群格", "subgroup lattice"),
    "semigroup": ("半群|半群的凯莱图", "semigroup|semigroup cayley graph"),
    "monoid": ("幺半群|幺半群的凯莱图", "monoid|monoid cayley graph"),
    "ring": ("环|有限环|交换环|模整数环", "ring|finite ring|commutative ring"),
    "ideal_lattice": ("理想格|环的理想格", "ideal lattice|ring ideal lattice"),
    "zero_divisor_graph": ("零因子图|环的零因子图", "zero-divisor graph|zero divisor graph"),
    "finite_field": ("有限域|有限域的理想格", "finite field|finite field ideal lattice"),
}
EXAMPLE_TYPES = tuple(_NAMES)
_ALIASES = {
    re.sub(r"\s+", "", alias.casefold()): family
    for family, names in _NAMES.items()
    for name in names
    for alias in name.split("|")
}

_POOLS = {
    "graph": ("simple", "directed", "weighted", "cycle", "complete", "complete_bipartite", "tree"),
    "simple": ("path", "cycle", "complete", "star", "wheel", "hypercube"),
    "bipartite": ("path", "complete_bipartite"),
    "regular": ("cycle", "complete", "hypercube"),
    "tree": ("binary_tree", "ternary_tree"),
    "lattice": ("boolean", "divisors", "diamond", "pentagon"),
    "hasse": ("boolean", "divisors", "diamond", "pentagon"),
    "group": ("cyclic_group", "klein", "dihedral", "symmetric", "quaternion"),
    "ring": ("ideal_lattice", "zero_divisor_graph"),
}
_GROUP_CHOICES = _POOLS["group"]
_ORDERED_GRAPH_TYPES = {
    "complete": ("K", (3, 4, 5, 6)), "path": ("P", (3, 4, 5, 6, 7)),
    "cycle": ("C", (4, 5, 6, 7)), "star": ("S", (4, 5, 6, 7)),
    "wheel": ("W", (5, 6, 7, 8)),
}

# Longest aliases win, so "带权有向图" remains a single type.
_TYPE_WORD = re.compile("|".join(re.escape(alias) for alias in sorted(_ALIASES, key=len, reverse=True)), re.I)
_REQUEST_WORD = re.compile(
    r"能不能|可不可以|麻烦|请你|帮我|给我|替我|随手|随便|随机|任意|任选|"
    r"我想要|我想看|我想|想看看|想看|想要|画出来|画一下|画画|画出|画|绘制|构造|生成|"
    r"给个|来个|来|看看|看|一个|一张|一幅|一棵|一条|一种|个|张|幅|棵|条|种|"
    r"例子|示例|简单一点|简单点|简单|小一点|小点|小型|大小你定|大小随意|大小无所谓|"
    r"你决定|你来定|你自己选|你看着办|好了|好啦|就可以了|就可以|就行了|就行|就好|"
    r"可以|请|的|一下|吧|啊|呀|呢|嘛|呗|"
    r"anexampleof|couldyou|canyou|please|randomly|generate|create|sketch|draw|show|"
    r"example|random|small|choose|any|me|the|an|a|"
    r"[\s,，。.!！?？;；、]",
    re.I,
)
_REQUEST_END = re.compile(r"(?:好了|好啦|就可以了?|就行了?|就好|看看|[吧啊呀呢嘛呗。!！?？])+$")
_REPEAT_REQUEST = re.compile(
    r"(?:(?:请|帮我|给我)\s*)?(?:再(?:画|来|生成)|重新画|换)(?:一[个张幅棵条种])?"
    r"(?:图|图形|一次|一个)?(?:看看|好了|吧|啊|。|！|!|？|\?)*"
)

_DRAW_REQUESTS = (
    re.compile(r"(?P<lead>(?:(?:请(?:你)?|能不能|可以|帮我|给我|麻烦|再|重新|随便|随机(?:地)?|任选|任意)\s*)*)"
               r"(?:在(?:当前)?画板(?:里|中|上)?[,，、\s]*)?(?:再|继续)?(?:画出?|绘制|生成|构造|添加|新增|创建|来)\s*"
               r"(?:(?:随机|随便|任选|任意)(?:的)?\s*|一[个张幅种棵条]\s*|个\s*)*"
               r"(?P<subject>.+?)[\s啊呀吧呢。！!？?]*"),
    re.compile(r"(?:随机|随便|任选|任意)\s*(?:一[个张幅种棵条]\s*)?(?P<subject>.+?)[\s啊呀吧呢。！!？?]*"),
    re.compile(r"(?:(?:please|randomly|can you|could you)\s+)*(?:draw|generate|create|plot|show|sketch)\s+(?:me\s+)?"
               r"(?:(?:an example of|a|an|any|random|randomly|small)\s+)*(?P<subject>.+?)[\s.!?]*", re.I),
)
_OPEN_SKETCH = re.compile(
    r"(?:(?:请(?:你)?|能不能|可以|帮我|给我|麻烦)\s*)*(?:随便|随机(?:地)?|任意)\s*"
    r"(?:画(?:画|一下|点什么)?|绘制|生成)[\s啊呀吧呢。！!？?]*"
)
_DELEGATED_DETAILS = re.compile(
    r"[,，。;；]\s*(?:随便(?:画(?:画|一下|一个)?|选(?:一个)?)?|你(?:决定|看着办|来定))[\s啊呀吧呢。！!？?]*$"
)
_CAPABILITY_REQUESTS = (
    re.compile(r"(?:(?:你|这里|这儿|DMate)\s*)?(?:能不能|可不可以|可以|能|会|支持)\s*"
               r"(?:(?:帮我|给我)\s*)?(?:画图|绘图|生图|画(?:数学|离散数学)图)[\s吗么嘛？?。]*", re.I),
    re.compile(r"(?:can|could)\s+(?:you|DMate)\s+(?:draw|generate)\s+(?:math(?:ematical)?\s+)?"
               r"(?:graphs|diagrams)[\s.!?]*", re.I),
)
_LIST_REQUEST = (
    re.compile(r"(?:(?:请|你|现在|目前|DMate|随机画图|随机生图|绘图|随机绘图|AI生图)\s*)*"
               r"(?:(?:支持|可以|能|列出|列一下)\s*)+(?:随机)?(?:画|绘制|生成)?\s*"
               r"(?:哪些|什么)(?:图形类型|图的类型|类型(?:的图)?|图形|图|结构)[\s啊呢？?。]*", re.I),
    re.compile(r"(?:有哪些|有什么)\s*(?:可以|能|支持)?(?:随机)?(?:画|生成)?(?:的)?"
               r"(?:图形类型|图的类型|类型(?:的图)?|图形|图|结构)[\s啊呢？?。]*"),
    re.compile(r"(?:what|which)\s+(?:kinds|types)\s+of\s+(?:graphs|diagrams)\s+"
               r"(?:can (?:you|DMate) (?:randomly )?(?:draw|generate)|are supported)[\s.!?]*", re.I),
)


def drawing_subject(requirement, *, independent=False):
    """Strip drawing instructions and conversational particles from a whole request."""
    text = unicodedata.normalize("NFKC", requirement).strip()
    text = _REQUEST_END.sub("", text).strip()
    text = re.sub(r"(?:不要|别)(?:画得)?太复杂(?:了)?", "", text).strip(" ,，;；")
    text = re.sub(r",\s*(?:don't|do not)\s+draw\s+it\s+too\s+(?:large|complicated)[.!?]*$", "", text, flags=re.I)
    for pattern in _DRAW_REQUESTS:
        match = pattern.fullmatch(text)
        if match:
            if independent and re.search(r"再|重新", match.groupdict().get("lead", "")):
                return None
            return match["subject"].strip()
    return None


def example_type(requirement, *, independent=False):
    """Resolve a supported type while retaining unrecognized mathematical conditions."""
    text = unicodedata.normalize("NFKC", requirement).strip()
    if independent and re.search(r"再|重新|刚才|之前|同样|同类型|照着|换|修改|添加|删除", text):
        return None
    if _OPEN_SKETCH.fullmatch(text):
        return "graph"
    subject = drawing_subject(_DELEGATED_DETAILS.sub("", text), independent=independent)
    if subject:
        category = _ALIASES.get(re.sub(r"\s+", "", subject.casefold()))
        if category:
            return category
    compact = re.sub(r"\s+", "", text).casefold()
    if not re.search(r"画|绘制|构造|生成|来|看|例子|示例|draw|generate|create|sketch|show|example", compact):
        return None
    matches = list(_TYPE_WORD.finditer(compact))
    categories = {_ALIASES[match[0].casefold()] for match in matches}
    if len(categories) != 1:
        return None
    remainder = _TYPE_WORD.sub("", compact)
    if _REQUEST_WORD.sub("", remainder):
        return None
    return categories.pop()


def repeated_example_type(requirement, history):
    """Retain the latest fully understood type for a plain request for another example."""
    text = unicodedata.normalize("NFKC", requirement).strip()
    if not _REPEAT_REQUEST.fullmatch(text):
        return None
    for message in reversed(history):
        if message["role"] == "user":
            category = example_type(message["content"], independent=True)
            if category:
                return category
            # An intervening unresolved instruction must be clarified first.
            return None
    return None


def _label(family, language):
    zh, en = _NAMES[family]
    return localized(zh.split("|")[0], en.split("|")[0], language)


def example_type_list(requirement, language):
    text = unicodedata.normalize("NFKC", requirement).strip()
    if any(pattern.fullmatch(text) for pattern in _CAPABILITY_REQUESTS):
        return localized(
            "可以画离散数学里的有限结构，例如图、树、群的 Cayley 图、环的理想格和偏序的哈斯图。"
            "你可以说想看哪种结构，也可以让我任选一个。",
            "I can draw finite structures from discrete mathematics, including graphs, trees, Cayley graphs, "
            "ideal lattices and Hasse diagrams. Describe what you want to see, or ask me to choose an example.",
            language,
        )
    if not any(pattern.fullmatch(text) for pattern in _LIST_REQUEST):
        return None
    groups = (
        (("图与树", "Graphs and trees"), EXAMPLE_TYPES[:EXAMPLE_TYPES.index("relation")]),
        (("关系、偏序和格", "Relations, posets and lattices"),
         EXAMPLE_TYPES[EXAMPLE_TYPES.index("relation"):EXAMPLE_TYPES.index("group")]),
        (("群、环和其他有限代数结构", "Groups, rings and finite algebraic structures"),
         EXAMPLE_TYPES[EXAMPLE_TYPES.index("group"):]),
    )
    return "\n".join(
        "**" + localized(*heading, language) + "**  "
        + localized("、", ", ", language).join(_label(family, language) for family in families)
        for heading, families in groups
    )


def _standard_graph(family, rng, language):
    structure = {"family": family}
    title = _label(family, language)
    if family in _ORDERED_GRAPH_TYPES:
        symbol, orders = _ORDERED_GRAPH_TYPES[family]
        order = rng.choice(orders)
        structure["order"] = order
        suffix = order - 1 if family in ("star", "wheel") else order
        title += f" {symbol}{suffix}"
    elif family == "hypercube":
        dimension = rng.choice((2, 3, 4))
        structure["dimension"] = dimension
        title += f" Q{dimension}"
    elif family != "petersen":
        partitions = (((2, 3), (2, 4), (3, 3)) if family == "complete_bipartite"
                      else ((2, 2, 2), (2, 2, 3), (2, 3, 3)))
        parts = rng.choice(partitions)
        structure["parts"] = list(parts)
        title += " K(" + ", ".join(map(str, parts)) + ")"
    return {"kind": "standard_graph", "structure": structure, "title": title}


def _edge_graph(family, rng, language):
    order = rng.randint(4, 7)
    directed = family in ("directed", "weighted_directed", "dag")
    weighted = family in ("weighted", "weighted_directed")
    options = list(permutations(range(order), 2) if directed and family != "dag" else combinations(range(order), 2))
    if family in ("connected", "forest", "multigraph"):
        path = [(n, n + 1) for n in range(order - 1)]
        if family == "forest":
            pairs = [pair for pair in path if pair[0] != order // 2 - 1]
        elif family == "multigraph":
            pairs = path + [rng.choice(path)]
        else:
            pairs = path + rng.sample([pair for pair in options if pair not in path], 2)
    elif family == "hamiltonian":
        cycle = [(n, n + 1) for n in range(order - 1)] + [(0, order - 1)]
        pairs = cycle + rng.sample([p for p in options if p not in cycle], 2)
    else:
        pairs = rng.sample(options, rng.randint(order - 1, order + 1))
    edges = [{"from": f"v{left}", "to": f"v{right}", "direction": "forward" if directed else "undirected"}
             for left, right in pairs]
    if weighted:
        for edge in edges:
            edge["weight"] = rng.randint(1, 9)
    return {
        "kind": "graph", "title": _label(family, language),
        "graph_family": family if family in ("forest", "multigraph") else "simple",
        "directed": directed, "weighted": weighted, "edges": edges,
        "vertices": [{"id": f"v{i}", "label": str(i + 1)} for i in range(order)],
    }


def _group_example(family, rng, language, subgroup=False):
    if family == "cyclic_group":
        order = rng.choice((3, 4, 5, 6, 8))
        group, generators, symbol = {"family": "cyclic", "parameter": order}, [1], f"Z{order}"
    elif family == "dihedral":
        degree = rng.choice((3, 4, 5))
        group, generators, symbol = {"family": family, "parameter": degree}, ["r", "s"], f"D{degree}"
    elif family == "symmetric":
        degree = rng.choice((3, 4))
        group, generators, symbol = {"family": family, "parameter": degree}, ["(1 2)", "(" + " ".join(map(str, range(1, degree + 1))) + ")"], f"S{degree}"
    else:
        generators, symbol = (["a", "b"], "V₄") if family == "klein" else (["i", "j"], "Q₈")
        group = {"family": family}
    name = _label(family, language) + " " + symbol
    if subgroup:
        return {"kind": "finite_subgroup_lattice", "group": group,
                "title": localized(f"{name} 的子群格", f"Subgroup lattice of {name}", language)}
    return {"kind": "finite_group_cayley", "group": group, "generators": generators,
            "title": localized(f"{name} 的 Cayley 图", f"Cayley graph of {name}", language)}


def _algebra_example(family, rng, language):
    if family == "subgroup_lattice":
        return _group_example(rng.choice(_GROUP_CHOICES), rng, language, subgroup=True)
    if family in _GROUP_CHOICES:
        return _group_example(family, rng, language)
    if family in ("semigroup", "monoid"):
        modulus = rng.choice((4, 5, 6))
        return {
            "kind": family + "_cayley", "semigroup": {"family": "modular_multiplication", "parameter": modulus},
            "generators": list(range(modulus)),
            "title": localized(f"模 {modulus} 乘法{_label(family, language)}的 Cayley 图",
                               f"Cayley graph of the multiplicative {_label(family, language)} mod {modulus}", language),
        }
    if family == "finite_field":
        order = rng.choice((4, 5, 8, 9))
        return {"kind": "finite_ideal_lattice", "ring": {"family": family, "parameter": order},
                "title": localized(f"有限域 F{order} 的理想格", f"Ideal lattice of the finite field F{order}", language)}
    modulus = rng.choice((6, 8, 9, 10, 12))
    return {"kind": "ideal_lattice_zn" if family == "ideal_lattice" else "zero_divisor_graph", "modulus": modulus,
            "title": localized(f"模整数环 Z{modulus} 的{_label(family, language)}",
                               f"{_label(family, language).capitalize()} of the ring Z{modulus}", language)}


def _lattice_example(family, rng, language):
    spec = {"family": family}
    title = _label(family, language)
    if family == "boolean":
        dimension = rng.choice((2, 3))
        spec["parameter"] = dimension
        title += f" B{dimension}"
    elif family == "divisors":
        number = rng.choice((6, 12, 18, 20))
        spec["parameter"] = number
        title = localized(f"{number} 的因子整除格", f"Divisor lattice of {number}", language)
    else:
        title += " M₃" if family == "diamond" else " N₅"
    return {"kind": "standard_lattice", "title": title, "lattice": spec}


def _relation_example(family, rng, language):
    if family == "equivalence":
        size = rng.choice((4, 5, 6))
        pairs = [[f"v{i}", f"v{i + 2}"] for i in range(size - 2)]
        closure = "equivalence"
        title = localized("按奇偶划分的等价关系", "Equivalence relation by parity", language)
    else:
        size = rng.randint(3, 5)
        pairs = [[f"v{i}", f"v{i + 1}"] for i in range(size - 1)]
        closure = rng.choice(("none", "transitive"))
        title = _label(family, language) if closure == "none" else localized("关系的传递闭包图", "Transitive closure of a relation", language)
    return {"kind": "relation_graph", "title": title, "relation_pairs": pairs, "relation_closure": closure,
            "vertices": [{"id": f"v{i}", "label": str(i + 1)} for i in range(size)]}


def _tree_example(family, rng, language):
    title = _label(family, language)
    if family == "logic_tree":
        return {"kind": family, "title": title, "expression": rng.choice(("¬p∧(q∨r)", "(p→q)∧r", "p↔(q∨r)"))}
    if family in ("binary_tree", "ternary_tree"):
        return {"kind": "full_mary_tree", "title": title,
                "structure": {"branching": 2 if family == "binary_tree" else 3, "height": rng.choice((2, 3))}}
    if family == "factor_tree":
        number = rng.choice((24, 36, 60, 90))
        return {"kind": family, "title": f"{title} {number}", "structure": {"number": number}}
    if family == "choice_tree":
        return {"kind": family, "title": title, "structure": {"choices": [["A", "B"], [str(i) for i in range(1, rng.randint(2, 4) + 1)]]}}
    if family == "recursion_tree":
        return {"kind": family, "title": title,
                "structure": {"initial": rng.choice((4, 8, 16)), "divisor": 2, "branching": 2, "base": 1}}
    return {"kind": "huffman_tree", "title": title,
            "structure": {"frequencies": [{"symbol": label, "weight": rng.randint(1, 15)} for label in "ABCD"]}}


def sample_example(family, language, *, rng=None):
    """Select a concrete, bounded specification for the requested type."""
    if family not in _NAMES:
        raise ValueError(f"Unknown diagram example type: {family}")
    rng = random if rng is None else rng
    category = family
    family = rng.choice(_POOLS[family]) if family in _POOLS else family
    if family in _ORDERED_GRAPH_TYPES or family in ("complete_bipartite", "complete_multipartite", "hypercube", "petersen", "eulerian"):
        spec = _standard_graph("cycle" if family == "eulerian" else family, rng, language)
    elif family in ("boolean", "divisors", "diamond", "pentagon"):
        spec = _lattice_example(family, rng, language)
    elif family in ("relation", "equivalence"):
        spec = _relation_example(family, rng, language)
    elif family in ("binary_tree", "ternary_tree", "huffman_tree", "factor_tree", "choice_tree", "recursion_tree", "logic_tree"):
        spec = _tree_example(family, rng, language)
    elif family in _GROUP_CHOICES or family in ("subgroup_lattice", "semigroup", "monoid", "ideal_lattice", "zero_divisor_graph", "finite_field"):
        spec = _algebra_example(family, rng, language)
    else:
        spec = _edge_graph(family, rng, language)
    actual = spec["title"]
    if category in ("bipartite", "regular", "eulerian"):
        spec["title"] = f"{_label(category, language)} ({actual})"
        actual = spec["title"]
    return spec, localized(f"这次随机选了「{actual}」。", f"This time I picked “{actual}” at random.", language)
