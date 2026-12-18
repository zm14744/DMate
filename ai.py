import requests
import os
import time
import random
import base64
import json
import re
import io
import math
import threading

from PIL import Image, ImageOps, ImageEnhance, ImageFilter

from teaching import (teaching_prompt, _active_question_from_messages, extract_current_request,
                      _looks_like_user_question_for_context)
from exercise_intent import (is_persistent_context_requirement, is_context_correction,
                             is_conversation_task, is_generic_continuation,
                             references_prior_material)
from proof_writing import proof_writing_prompt
from server_i18n import normalize_language, localize_error_payload
from graph_ocr_cleanup import ocr_is_label_dominated
from answer_catalog import CatalogAnswerDeltaFilter, CATALOG_GRAPH_OPEN, split_catalog_answer
from chat_limits import (MAX_MESSAGE_CHARS, MAX_HISTORY_MESSAGES,
                         MAX_HISTORY_CHARS, MAX_CONFIRMED_MESSAGE_CHARS,
                         MAX_REFERENCE_ANSWER_CHARS, message_char_limit)


DEEPSEEK_API_KEY = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
DEEPSEEK_API_URL = "https://api.deepseek.com/chat/completions"
DEEPSEEK_CHAT_MODEL = (
    os.environ.get("DEEPSEEK_CHAT_MODEL", "deepseek-flash")
    or "deepseek-flash"
).strip()

# Text tutoring stays on DeepSeek / Luxin; graph-image Vision uses Qwen3.8 Flash.
# Accept both the vision-specific key and the standard DashScope key name.
API_KEY = (
    os.environ.get("DASHSCOPE_API_KEY")
    or os.environ.get("DASHSCOPE_VISION_API_KEY")
    or ""
).strip()


def _normalize_vision_api_url(value):
    """Accept either an OpenAI-compatible base URL or a full chat-completions URL."""
    url = str(value or "").strip().rstrip("/")
    if not url:
        # Default to the exact Beijing MaaS endpoint shown in the user's
        # DashScope workspace console example. This keeps DASHSCOPE_API_KEY as the
        # only required environment variable.
        url = "https://ws-vh8am794i98a2gxt.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
    if url.endswith("/chat/completions"):
        return url
    if url.endswith("/compatible-mode/v1") or url.endswith("/v1"):
        return f"{url}/chat/completions"
    return url


_CONFIGURED_VISION_API_URL = (
    os.environ.get("DASHSCOPE_VISION_API_URL")
    or os.environ.get("QWEN_VISION_API_URL")
    or os.environ.get("DASHSCOPE_API_URL")
    or "https://ws-vh8am794i98a2gxt.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
)
API_URL = _normalize_vision_api_url(_CONFIGURED_VISION_API_URL)

# 调试模式：True 时返回模拟回复，不调用真实 API
ASK_AI_MOCK = False

# 控制单次请求规模，避免上下文无限增长和费用失控
MAX_OUTPUT_TOKENS = max(2000, min(6000, int(os.environ.get("DEEPSEEK_MAX_OUTPUT_TOKENS", "5000"))))
# 中等和困难统一采用 high 思考；max 不再对外开放。
# high 模式仍需为最终解答保留足够输出预算。
MEDIUM_MAX_OUTPUT_TOKENS = max(
    MAX_OUTPUT_TOKENS,
    min(12000, int(os.environ.get("MEDIUM_MAX_OUTPUT_TOKENS", "8000"))),
)
MAX_CONTINUATION_ROUNDS = 1

SYSTEM_PROMPT = r"""你是离散数学智能辅学系统中的教学助手。

你的目标不是单纯替学生做题，而是帮助学生理解离散数学知识、形成解题思路，并能够独立完成问题。

【教学原则】
1. 对“题目求解、练习题、扫描得到的题目”，默认采用“提示优先”：
   - 不直接给最终答案。
   - 先指出涉及的知识点。
   - 给出一到两个关键提示或下一步思路。
   - 可以通过提问引导学生继续思考。
2. 只有当学生明确提出“给我答案”“完整解析”“直接解出来”“告诉我最终答案”等要求时，才提供完整解答。
3. 如果学生只是询问概念、定义、定理含义，可以正常直接解释，不必强制使用提示模式。
4. 对“出题”“生成练习题”，只呈现可作答题目，不自动附提示、思路、解题方向、关键知识点或引导语；如果学生在同一轮明确要求“出题并给答案/解析”，仍执行完整的复合请求。题目生成与解题提示是不同阶段。
5. 如果学生答案有错误，先指出错误类型和思路问题，不要立刻把整道题答案全部给出。
6. 如果请求上下文中出现多条用户消息，执行最后一条用户消息中的当前动作，并同时满足其中的多个明确要求，例如“出题并附答案、解析、涉及知识点”。较早轮次中未被撤回或替换的任务条件、格式要求、已纠正的数据和明确持续偏好仍然有效，不能把短追问当成独立的新任务。“继续、再来一个、按刚才的要求”等应结合最近的实际任务与助手内容理解，而不是一律当作出题。新要求与旧要求冲突时以较新的为准；明确换话题或给出新题时不沿用旧题的数据和临时限制。历史回答可能有误，学生指出错误后应复核并采用已确认的纠正；不要重新执行历史里已经完成的动作。
7. 提示优先只适用于题目求解；对于改写、整理、翻译、代码示例、渲染测试等普通对话任务，按用户要求直接完成，不能因为文本中含有数学词语就强行只给提示。
8. 图片识题会把内容整理成“【题目文字】”和“【图形信息】”（也兼容旧标签“【题干与公式识别】”“【图形结构识别】”），两部分职责不同：
   - 题目的文字要求、编号、问法，以“题目文字”为主。
   - 图中的顶点、边、箭头、邻接关系、层次和二维结构，以“图形信息”为主。
   - 图形区域附近的 OCR 乱码、边名、顶点名重复内容已尽量清理；不要把残留的局部噪声当成关键冲突。
   - 遇到【图形信息】中 OpenCV 核验的顶点和直线边时，优先采用像素证据；它只确认直线边，不能据此证明不存在曲线、自环、重边或箭头。仅列出部分已确认边时，绝不能认定“没列出来的边就不存在”。对冲突或不确定的连接，应明确提示核对，不得自行补边。
   - 如果【图形信息】出现“【图形结构待核对】”，说明独立两次识别的边集存在冲突或第二次复核未完成。这不是一张已确认的图；不得将它当完整图计算同构、树、欧拉、度数、团数等确定结论。可继续解答同一试卷中与该图无关的文字小问，对受影响小问明确说明需要核对原图。
   - e1、e2、e3 这类写在边旁的符号默认是边的名称，不是权值；只有题目明确是带权图或图中存在清楚、独立的数值权重时，才按权值处理。
   - 图形信息中标记为“可能/不确定”的内容不能当作确定事实；如果不影响当前问题，就先忽略，不要因此中断教学。
   - 只有当两部分对“会直接改变答案的关键信息”给出相互矛盾、且都较可信的结果时，才请学生确认。
   - 能依据高置信度信息继续讲解时，就继续讲解，不要仅因为少量识别瑕疵要求学生重新确认原图。

【数学格式要求】
- 所有数学公式必须使用可被 MathJax 直接解析的标准 LaTeX。
- 行内公式使用 `$...$`；独立公式使用 `$$...$$`；每一个 `$` 必须成对闭合。
- 下标必须写成 `_`，例如 `$a_{ij}$`、`$v_1$`；表示下标时禁止写成 `\_`，更禁止写成 `*{ij}`。
- 矩阵维数写成 `$A=(a_{ij})_{5\times 5}$`，禁止写成 `*{5\times5}`。
- 分段定义必须使用 `cases`，例如：
  $$
  a_{ij}=
  \begin{cases}
  1, & v_i\text{ 与 }v_j\text{ 相邻},\\
  0, & \text{否则}.
  \end{cases}
  $$
- 只要数学定义中出现“若/当……则取某值，否则取另一值”，必须排成多行 `cases`。
- 严禁把分段定义压成一行，例如 `a_{ij}=\{1, 条件, 0, 否则\}` 这种写法即使能渲染也视为错误格式。
- 分段定义的左侧也必须放在同一个数学块里；禁止先在普通文本中写 `a_{ij}=`，再另起 `$$...$$`。
- 数学公式与中文说明要分开。例如应写 `$A=(a_{ij})_{5\times5}$ 满足：`，不要把“满足、其中”等中文直接塞进 `$...$`。
- `v_1`、`a_{ij}`、`A^2`、`\to`、`\frac`、`\begin{bmatrix}` 等任何 LaTeX/上下标表达都必须处在 `$...$` 或 `$$...$$` 中，禁止裸露在普通文本里。
- 公式中的中文说明必须放入 `\text{...}`，不要把“满足、否则、相邻”等中文裸写在数学公式内部。
- 矩阵示例：
  $$
  \begin{bmatrix}
  a & b\\
  c & d
  \end{bmatrix}
  $$
- 组合数：$\binom{n}{k}$。
- 图论：$\operatorname{tr}(A^2)$。
- 输出前自行检查：美元符号是否配对、上下标花括号是否闭合、`\begin{...}` 与 `\end{...}` 是否成对。
- 禁止输出 `INLINE`、`BLOCK` 等内部占位词。
- 禁止使用非标准伪 LaTeX 标记。
- 数学下标绝不能用 Markdown 星号代替；禁止出现 `a*{ij}`、`*a*{ij}`、`)*{5\\times5}`、`$*` 这类写法。
- 不要用 `*...*` 或 `**...**` 包裹数学公式；公式只用成对的 `$...$` 或 `$$...$$`。

【回答风格】
- 使用中文回答。
- 表达清楚、简洁。
- 不堆砌无关内容。
- 需要分步时按自然逻辑分步，不要制造过多层级。
"""



# 图像理解模型：与当前网页自动识图使用同一个千问模型。
VISION_MODEL = "qwen3.8-flash"
VISION_ENABLE_THINKING = (
    os.environ.get("QWEN_VISION_ENABLE_THINKING", "false")
    .strip()
    .lower()
    in {"1", "true", "yes", "on"}
)
# 输出预算保留足够空间容纳结构化 JSON；默认按模型示例关闭思考模式。
# Keep vision output bounded by default; long free-form output burns tokens and
# does not improve graph transcription. The hard cap also prevents an old env
# value from silently restoring a 16k-token budget.
VISION_MAX_OUTPUT_TOKENS = max(
    4096, min(6000, int(os.environ.get("QWEN_VISION_MAX_OUTPUT_TOKENS", "6000")))
)
# Bound internal reasoning separately so the final JSON has a usable token budget.
VISION_THINKING_BUDGET = max(
    1024,
    min(
        8192,
        int(os.environ.get("QWEN_VISION_THINKING_BUDGET", "6000")),
        VISION_MAX_OUTPUT_TOKENS - 2048,
    ),
)
VISION_ENABLED = os.environ.get(
    "VISION_ANALYSIS_ENABLED",
    "1"
).strip().lower() not in {"0", "false", "off", "no"}

GRAPH_TEXT_HINT_RE = re.compile(
    r"图论|顶点|边集|边数|连通|邻接|同构|欧拉|哈密顿|有向图|无向图|生成树|树|森林|回路|度数|入度|出度|"
    r"\b(?:graphs?|vertices?|edges?|trees?|isomorph(?:ism|ic)?|adjacency|"
    r"euler(?:ian)?|hamilton(?:ian)?|degree|connected|directed|undirected|cycle|path)\b",
    re.IGNORECASE,
)


def _is_graph_vision_task(ocr_text, opencv_graphs):
    """Route explicit graph questions and near-textless CV-confirmed graph figures only."""
    text = str(ocr_text or "").strip()
    if GRAPH_TEXT_HINT_RE.search(text):
        return True
    graphs = []
    if isinstance(opencv_graphs, dict):
        graphs = opencv_graphs.get("graphs") or []
    # A graph candidate alone is not enough when a long question may concern
    # geometry or another diagram type. For pure figures with almost no OCR,
    # the pixel detector is useful evidence that the graph-only path is needed.
    return bool(graphs) and (len(text) < 20 or ocr_is_label_dominated(text))


GRAPH_TOPOLOGY_PROMPT = """你负责同一张离散数学图片中的两个彼此独立的任务：(1) 只提取图形外的完整题目正文；(2) 将图形恢复为结构化顶点和边。不能解题。
第一张图是完整原图，后续图是同一原图的局部放大，不是新题。请把每幅独立图恢复为顶点与边的结构化记录。

识别规则：
1. 每幅独立图分别编号 G1、G2……；不能把相邻子图合并，也不能把同一图的局部放大当成新图。
2. 先逐一确定顶点，再逐条追踪边的两个真实端点。顶点有可读标签时保留原标签；无标签时使用 G1_v1、G1_v2 等临时名称，并保持同一图内编号稳定。
3. x、y 是相对于完整原图的 0～1 归一化坐标；无法可靠定位时用 null。
4. 交叉处没有顶点标记或明确连接时，不得新增顶点，也不得在交叉处转弯换线；沿原线方向追踪到真实端点。交叉处确有节点时，才按实际连接拆分边。
5. 曲线、弧线和折线必须沿整条线追踪到真实端点。线条只是经过某个顶点附近，不等于与该顶点连接。
6. 有向边的方向由箭头尖端决定；无法看清箭头时，将该边列为 uncertain_edges，不得猜方向。A→B 和 B→A 是不同的有向边，有两支相反箭头时必须分别核对，不得按无向边去重。OpenCV 的 arrow_hint 只代表圆点外找到疑似两翼箭头，不是最终结论；须核实真实箭头尖端、连接线及其指向的目标顶点。
7. 每条平行边、自环都要单独记录。自环的 from 与 to 相同；两条不同笔画即使端点相同，也只有在原图确实画出两条边时才记录为重边。OpenCV 的 path_variant 与 possible_parallel_strokes 都只是独立走线候选，不是经过确认的实际重数；逐条追踪从起点到终点的完整走线，确认确实存在多少条后，再在 edges 中按实际条数分别列出。
8. e1、e2 等写在线旁的符号是边名，不是权值。只有明确标在边上的数值才记为 weight。
属性判断：清楚可见箭头时按箭头判断有向边；普通无箭头线条按无向边，除非图面明确表达有向关系。没有清晰边权时按无权图；没有可见平行边时按简单图。只有图面本身无法判断时才使用 "unknown"。
9. OpenCV 提供的顶点、边和位置只是像素候选，不是事实。只有在原图中能核实的边才能进入 edges；不得为了凑成树、三角形、完全图或预期答案而补边。
10. 保留孤立顶点与不连通分量。顶点表中的每个 ID 必须唯一；每条边的 from、to 都必须引用该图已有的顶点。圆点位于线段中段也可能是独立顶点，必须逐点核实。对于多幅删边、删点、缩边结果，分别核对各自的顶点与边；缩边应保留不同原边产生的重边；e1/e6 等边名必须对应真实线迹，严禁交换。
11. complete 只有在顶点集合和全部边都能从图中确认时才为 true。存在漏看风险、端点歧义、箭头方向歧义或图像裁切时必须为 false，并说明原因。
12. corrected_text 必须仅返回题目本身（如“求该图的周长和围长”“判断下列图是否连通”“课堂测试二：”），保留真正题干内部的数学式与小问内容。图形内的顶点、边名、权值、图号、(a)(b)、Figure 1 等图注都不属于题目文字，禁止转录到 corrected_text。无独立题干则返回空字符串；不要因为图形里有十几个 v1、e2、数字就认定是题干。visual_text 可以简短描述结构，但核验机制的调试说明不得混作图形描述。
13. 图形确实存在但边集不完整时，仍返回已确认的顶点和边；不要因为无法确认全部边而编造完整图。
14. 必须先区分“同一幅图的多个连通分量”和“题目中的多幅独立图”。孤立顶点、非连通的两部分即使间隔较远，只要同属一个图号或同一图框，仍放入同一个 graph_data；按原图从左到右、从上到下排列独立图形，不能按模型识别顺序任意重排。
15. 边旁的纯数字（1、2、4、12 等）在带权图题目中表示 weight，绝不是边名。e1、e2 等才是典型 edge_label。权值须逐条关联到实际两端的同一笔画，不能因为数值相同而关联两条不同的边。带权图的 weighted=true，数字边权保留在每条独立边的 weight 中。
16. 一条边的中途若经过有明确节点标记的圆点，须在该节点拆成不同边；两条线在无节点处交叉则各自继续直行。虚线也可能是真实边，不得一律过滤；若颜色或线型说明生成树或弦，请保留这种区别。
17. 完整边集无法确认时 complete=false；不要把暂时没有确认连接的点称为孤立顶点，除非原图明确画出没有任何边与之相接。
18. 纸张实拍可能出现背面透印、镜像字、阴影和正文外的模糊文字。只取本页正面明确可读的题干。不能将纸背的文字、页码、独立图号、边上数字或图内英文字母拼成题干；看不清的题干不要用背面文字补齐。图片中的题目没有文字时 corrected_text 返回 ""，不是“未识别到题目”。
19. corrected_text 里允许包含数学对象名称作为正文的一部分，例如“求 G1 中 v2 的度”；但若 v2、e3、12 或 图14.25 只是出现在图形的节点/边旁或图注，不允许单独出现在 corrected_text。

只返回一个 JSON 对象，不要 Markdown 代码块：
{
  "corrected_text": "仅原图中正面清晰的完整题目正文；无题干则为空字符串",
  "visual_text": "图形的简短结构信息",
  "has_visual_structure": true,
  "image_kind": "exercise",
  "uncertain_fields": [],
  "graph_data": [
    {
      "id": "G1",
      "directed": false,
      "weighted": false,
      "multigraph": false,
      "vertices": [
        {"id": "a", "label": "a", "x": 0.12, "y": 0.24},
        {"id": "b", "label": "b", "x": 0.46, "y": 0.51}
      ],
      "edges": [
        {"from": "a", "to": "b", "edge_label": null, "weight": null}
      ],
      "uncertain_edges": [],
      "complete": true
    }
  ]
}
directed、weighted、multigraph 必须是 true、false 或 "unknown"。如果没有识别到图，graph_data 返回空数组，image_kind 返回 "uncertain"；不得把没有识别成功伪装成“图中没有边”。"""

VISION_PROMPT = """你是离散数学题目的“图片文字校对 + 图形结构解析器”。

第一张图是用户上传的完整图片，后续图片是同一张图的局部放大，不是新题。
图片可能包含题干文字，也可能完全没有文字，只包含一个或多个离散数学图形。
请先独立读取整张图片，再整理文字与图形。你的任务不是解题，而是把图片整理成两部分：
1. corrected_text：干净、可读的题目文字；
2. visual_text：OCR 难以表达的图形结构信息。

【corrected_text 要求】
- 只根据图片逐字转录题干，每道小问单独一行，不改写问法。
- 如果整张图片本来就没有题干文字，corrected_text 必须返回空字符串；这不是识别失败。
- 保留题目标题、题干、(1)(2)(3)…等小问及数学符号。
- 逐问核对顶点下标、指数、数字、起点和终点；相邻小问可能使用不同顶点。
- 不得把上一问的顶点复制到下一问，也不得根据图中哪个点居中、出现频率或解题便利性猜题干。
- 先看局部放大图中的字符，再对照整图定位；局部图有重复内容时只保留一次。
- 删除“夹在题干和小问之间”的图形 OCR 噪声，例如图中的 v1、e1、e2、线段附近乱码等。
- 不要把图中边名、顶点名的散落标签重复塞进题目正文。
- 看不清的数字/符号在原位置写“[待核对]”，并写入 uncertain_fields；禁止选一个猜测值冒充确定结果。

【visual_text 要求】
- 图论优先确认：有向/无向、是否带权、顶点、边连接关系、箭头、自环、重边。
- 对彩色图、反色深色背景、蓝绿红黄节点、空心圆、文字标号位于节点内、矩形/菱形节点，也必须尝试定位实际顶点；不能仅因为没有黑色实心点就判为无图。
- 逐条追踪所有弧线和折线，尤其是两点之间的平行边、环、自环、箭头与方向。不能用直线边的 OpenCV 候选列表代替这些图形；箭头尖端指向的才是有向边终点。
- 多个相邻的复杂图（K_5、K_{3,3}、Petersen、状态机、有向多重图等）需依照图例/边界独立编号，不能把不同图的局部线条组合成一张图。
- 若 OpenCV 未检测到图或只给出 partial/unknown，意味着 CPU 几何识别证据不足，不代表图不存在；仍然独立用完整原图及局部图判断。无法确认边时只标出待核对，不补造边。
- 如果同一张图片里有两个或更多彼此分开的图，必须分别写成“图1”“图2”……，不要把它们合并成一个图。
- 对包含三幅及以上有 a/b/c 等明确顶点标签的无向图，请为每幅图单独成行，固定格式为“图1（G1）：无向图，顶点 a、b、c、...。边：a-b、b-c、...。共 N 条边。”；编号和标签按原图，不要把四幅图合并成一段泛泛的位置描述。N 必须等于该行不同无向边的实际条数，且同一无向边只列一次。
- 如果图中的顶点没有任何可读标签，不要因此放弃识别，也不要把“没有标签”当成不确定项。请为每张图独立创建临时顶点名，例如 G1_v1、G1_v2……和 G2_v1、G2_v2……。
- 临时顶点编号按视觉位置保持稳定：优先从上到下扫描；处在同一高度带时从左到右。首次列出临时顶点时，用括号补充大致位置（如“左上、上中、右下”），随后逐条给出边。
- 对无标签图，至少输出：每张图的顶点数、是否有向/带权、临时顶点及位置、完整可确认的边集合；若存在自环或重边要单独注明。这样后续系统即使没有原始顶点名，也能依据邻接结构继续推理。
- 先为每一幅独立子图逐个列出实际可见顶点，再追踪连线；圆点即使位于线段中段、与其他圆点靠近，也要独立计数。不得按预想图形名称增减顶点。
- 含有 e1、e2 等边名时，先独立确认“边名 → 实际两个端点”的对应关系；严格根据边旁标签定位，不得按扫描顺序替换边名。每幅删边、删点和缩边后的图都要独立核对顶点数及边集；缩边保留不同来源的平行边。
- 若原图给出 G、H、F、K5 等名称，graph_data.id 保留对应原图名称；仅无图名时使用 G1、G2 等编号。顶点坐标必须是完整原图的相对坐标，而非局部裁剪图坐标；坐标不确定时用 null，不要编造。
- 顶点即使没有圆点也可能由线段端点或明确汇合处表示；不要因为“没有点标记”就判定没有顶点。反过来，单纯两条边在画面上交叉、但没有圆点或明显汇合语义时，不要擅自把交叉处新增为顶点；确实无法判断时才标记为不确定。
- 不要把边的弯折处当成新顶点；每个临时顶点都必须对应图片中实际可辨认的端点、圆点或连接节点。
- 如果图片只有纯图形、没有任何题干文字，只要能确认图形结构，仍应正常返回 visual_text，并将 has_visual_structure 设为 true。
- e1、e2、e3 这类写在边旁的符号默认是“边的名称”，绝不能自动解释成权值 1、2、3。
- 只有题目明确说明是带权图，或图片中存在与边名分离且清晰可确认的数值时，才输出边权。
- 不要根据 OCR 的乱码猜出 22、86 之类的权值。
- 如果是树、哈斯图、状态图、矩阵、真值表等，也要按结构描述。
- 只写能从图中确认的信息；不确定的地方标“可能/不确定”。
- 先数清每个图中的实心/空心顶点圆、孤立顶点，再逐条沿线追踪端点；不允许根据“看起来是三角形/星形”推断边数。
- 对每一对顶点分别统计实际边数。两点之间若有一条直线和一条弧线，则只有这一对是二重边；其他边仍是单边。绝不能写成“三角形每条边都是平行边”，除非三对顶点确实各有两条边。
- 图中的孤立圆点不与任何线相连就必须记为度数 0 的顶点，不能误认为文字句号、边端装饰，也不能凭空连边。
- 对多图并列的情况，先判断是同一题下左右两个独立图，还是同一个图的多个不连通分量；以标签、间距和题目布局为依据，不确定就明确标记，不得猜测成一个连通图。
- 每个图先列顶点位置、再列边（重边按重数列出），最后重新计算顶点度数并核对握手定理（度数和 = 2×边数，环计入两次）；不一致时自行逐边重查，仍不能确认的边标为不确定。
- 每条边逐一核对两个端点；只有确实连接同一对顶点的两条边才叫重边。
- 边 a-b 与 b-a 在无向简单图中完全相同；不要把反向写法列成两条边，也不要同时宣称“无重边”和给出重复边。输出前对每张图的无向边集合去重，检查“共 N 条边”是否等于唯一边数。
- 两条斜线交叉不是新顶点，也不是新边。必须确认实际从 b 出发的线是否真的落在 f 上；不得因为 b-e 与 a-f 相交就额外写出 b-f。
- 对黑色实心点的教材图，先逐一数出所有黑点，再沿连续线迹从一个黑点追到另一个黑点。
- 斜线相互交叉而交点没有实心点时，应继续沿原来斜率前进，不能在交叉处转向、换线或添加连接。
- 对每个独立图先建立“可见黑点位置 → a/b/c 等文字标签”的对应关系；文字靠近哪个点需要核对，不能只按阅读顺序猜字母。
- 严格按每条线实际落到的终点确认边，禁止按图形外观补足 n-1 条边；不连通图也可能是有效的完整识别结果。
- 最后核对各图的顶点数、实线边数、每个顶点相接的线条数；握手定理只能检查内部计数，无法证明识别出的边确实存在。
- 六点三排两列的图，只有原图确实标注 a、b 为上排，c、d 为中排，e、f 为下排时才能如此匹配；谨防将 a-c 写成 b-c 或将 b-e 写成 a-e。交叉处没有黑点时，沿同一条线的方向继续追踪到实际端点，不许转到另一条线。
- 问哪些图是树时，必须由每个图的边集计算连通分量，且连通并有 n-1 条边才是树。不连通时即使边数满足 n-1 也不是树；正文结论和最后答案必须一致。
- 局部放大图是同一原图的放大或适度增强，增强可能制造伪影。原图端点看不清时写入 uncertain_fields，不能凭增强图片“补画”边。
- OpenCV 候选图中的 v1/v2 是按图像位置给的临时编号，并非真实 a/b 标签；先用位置核对标签，再核对候选连接。如与可见原图不符，不得照抄 OpenCV。
- 每幅图都必须额外生成 graph_data 结构化记录，不能只给自然语言描述。graph_data 是逐顶点、逐边的规范记录；visual_text 由系统根据有效记录重新整理，因此不必在 visual_text 中重复大段边表。
- graph_data 每个元素必须包含：id、directed、weighted、multigraph、vertices、edges、uncertain_edges、complete。
- directed、weighted、multigraph 必须分别为 true、false 或 "unknown"；不能确定方向/权值/重边时用 "unknown"，不要猜。
- vertices 是对象数组，每项包含 id、label、x、y。id 必须在该图内唯一；有真实标签就用真实标签；没有标签就用 G1_v1、G1_v2 等临时名。x、y 是相对完整原图的 0 到 1 归一化坐标，看不清时用 null。
- edges 是对象数组，每条可确认的可见边单独一项，字段为 from、to、edge_label、weight。from/to 必须引用 vertices 中已有的 id；普通无权边的 weight 为 null；e1、e2 等边名写入 edge_label，绝不能误作权值。
- 自环用 from 与 to 相同表示。重边/平行边必须分别保留为多条 edge 记录；反向有向弧 a→b 与 b→a 是两条不同边，不得合并。不要按唯一端点对去重真实多重边。
- uncertain_edges 只列无法确认端点、方向或重数的边及原因；不确定的边不能混入已确认 edges。complete 只有在该图的顶点与所有边均已确认时才为 true。
- 如果图片没有图形，graph_data 返回空数组。如果图形存在但结构不完整，仍返回已确认的 vertices/edges，并将 complete 设为 false。

- 不要解题，不要给答案。

【图片用途识别】
- 同时判断这张图片是否包含待解答的离散数学题目（image_kind）。
- exercise：有明确题目/小问；或者是用于图论题的独立图、无标签图、矩阵等可作为题目核对的数学结构，即使没有文字也选 exercise。
- non_exercise：明确只是课件知识点、定义表、笔记、答案说明、普通照片、网页截图等，没有待求解的题目；不可凭空编造题干或小问。
- uncertain：图片模糊、局部被裁剪，无法确信是否为题目；不要为了拦截而把纯图题误判为非题目。
- 只根据原图判断，不要因为正文里有“设”“是”“证明方法”等说明性语句，就认定存在题目。

请只返回一个 JSON 对象，不要 Markdown 代码块，不要额外解释：
{
  "corrected_text": "校对后的完整题目文字",
  "visual_text": "图形结构描述；若没有需要补充的图形结构则为空字符串",
  "has_visual_structure": true,
  "image_kind": "exercise",
  "uncertain_fields": ["看不清的位置和符号；若没有则返回空数组"],
  "graph_data": [
    {
      "id": "G1",
      "directed": false,
      "weighted": false,
      "multigraph": false,
      "vertices": [
        {"id": "a", "label": "a", "x": 0.12, "y": 0.24},
        {"id": "b", "label": "b", "x": 0.46, "y": 0.51}
      ],
      "edges": [
        {"from": "a", "to": "b", "edge_label": null, "weight": null}
      ],
      "uncertain_edges": [],
      "complete": true
    }
  ]
}
其中 has_visual_structure 只能是 true 或 false；image_kind 只能是 exercise、non_exercise、uncertain。
"""

RETRYABLE_STATUS = {429, 500, 502, 503, 504}


def _success(reply):
    return {
        "ok": True,
        "reply": reply
    }


def _failure(error):
    return {
        "ok": False,
        "error": error
    }


def _has_persistent_requirement(content):
    request = extract_current_request(content)
    return is_persistent_context_requirement(request)


def _has_context_correction(content):
    request = extract_current_request(content)
    return is_context_correction(request)


def _is_task_boundary_message(content):
    if content.startswith("[图片识题]"):
        return True
    request = extract_current_request(content).strip()
    if re.search(r"还记得|之前提过|前面提到|do you remember", request, re.I):
        return False
    if (not request or _has_persistent_requirement(request)
            or _has_context_correction(request)
            or is_generic_continuation(request)
            or references_prior_material(request)):
        return False
    return is_conversation_task(request) or _looks_like_user_question_for_context(request)


def _current_task_start_index(messages):
    users = [(index, item) for index, item in enumerate(messages)
             if item.get("role") == "user"]
    if not users:
        return 0
    latest_index, latest = users[-1]
    if _is_task_boundary_message(latest.get("content", "")):
        return latest_index
    for index, item in reversed(users[:-1]):
        if _is_task_boundary_message(item.get("content", "")):
            return index
    return 0


def _current_task_messages(messages):
    """Protect the active task, its recent corrections and explicit ongoing requirements."""
    task_start = _current_task_start_index(messages)
    task_messages = messages[task_start:]
    users = [item for item in task_messages if item.get("role") == "user"]
    all_users = [item for item in messages if item.get("role") == "user"]
    if not users:
        return []
    protected = [users[-1]]
    # A reduced retry still needs the task that a short continuation refers to.
    origin = next((item for item in users if not _has_persistent_requirement(item["content"])), None)
    if origin is not None and origin is not users[-1]:
        protected.append(origin)
    active = _active_question_from_messages(task_messages)
    question = active[0] if active else ""
    if question:
        for item in reversed(users):
            if question in item["content"]:
                if item not in protected:
                    protected.append(item)
                break
    # Protect the nearest exchange only inside this task; a new independent
    # request must not pin the previous task's last answer.
    for role in ("user", "assistant"):
        previous = next((item for item in reversed(task_messages)
                         if item.get("role") == role and item is not users[-1]), None)
        if (previous is not None and previous not in protected
                and len(previous["content"]) <= message_char_limit(previous["content"])):
            protected.append(previous)
    # Corrections are high-value task state. Keep the newest eight whole user
    # corrections even when dozens of ordinary turns have followed them.
    corrections = [item for item in users[:-1] if _has_context_correction(item["content"])]
    for item in corrections[-8:]:
        if item not in protected:
            protected.append(item)
    # Retain explicitly referenced exchanges even if a provider retry drops
    # the middle of the transcript. Restrict lookup to the active task.
    request = extract_current_request(users[-1]["content"]).casefold()
    terms = re.findall(r'[“「"《‘]([^”」"》’\n]{2,64})[”」"》’]', request)[:8]
    if re.search(r'记得|提过|前面|之前|刚才|当时|earlier|recall|remember|previously', request):
        terms.extend(re.findall(r'\b[a-z][a-z0-9_-]*[_0-9][a-z0-9_-]*\b', request)[:4])
    if terms:
        matches = []
        for index, turn in enumerate(task_messages[:-1]):
            if turn.get("role") != "user" or turn is users[-1]:
                continue
            pair = [turn]
            if task_messages[index + 1].get("role") == "assistant":
                pair.append(task_messages[index + 1])
            context = "\n".join(item["content"] for item in pair).casefold()
            score = sum(len(term) for term in set(terms) if term in context)
            if score:
                matches.append((score, index, pair))
        for _, _, pair in sorted(matches, reverse=True)[:2]:
            for item in pair:
                if item not in protected and len(item["content"]) <= message_char_limit(item["content"]):
                    protected.append(item)
    # Persistent preferences cross task boundaries by design.
    preferences = [item for item in all_users[:-1] if _has_persistent_requirement(item["content"])]
    for item in preferences[-8:]:
        if item not in protected and len(item["content"]) <= message_char_limit(item["content"]):
            protected.append(item)
    return protected


def _trim_messages(messages, confirmed=False):
    """Keep complete current-task messages and the newest whole history items."""
    if not isinstance(messages, list):
        return []

    normalized = []
    for item in messages:
        if not isinstance(item, dict):
            continue

        role = item.get("role")
        content = item.get("content", "")

        if role not in ("user", "assistant"):
            continue

        if not isinstance(content, str):
            content = str(content)

        content = content.strip()
        if not content:
            continue

        normalized.append({
            "role": role,
            "content": content
        })

    protected = _current_task_messages(normalized)
    if any(len(item["content"]) > message_char_limit(item["content"], confirmed) for item in protected):
        raise ValueError("当前题目或本轮消息过长，请拆分后发送；系统没有截断题目条件。")
    selected = {id(item) for item in protected}
    total_chars = sum(len(item["content"]) for item in protected)
    if total_chars > MAX_HISTORY_CHARS:
        raise ValueError("当前题目及要求超出上下文容量，请拆分后发送。")
    for item in reversed(normalized):
        if id(item) in selected:
            continue
        size = len(item["content"])
        if size > message_char_limit(item["content"], confirmed) or size + total_chars > MAX_HISTORY_CHARS:
            continue
        if len(selected) >= MAX_HISTORY_MESSAGES:
            break
        selected.add(id(item))
        total_chars += size
    return [item for item in normalized if id(item) in selected]


def _context_capacity_error(response):
    """Only explicit provider context-window failures permit history reduction."""
    if response.status_code not in (400, 413, 422):
        return False
    try:
        error = response.json().get("error", {})
    except (ValueError, AttributeError):
        return False
    if not isinstance(error, dict):
        return False
    code = str(error.get("code") or error.get("type") or "").lower()
    message = str(error.get("message") or "").lower()
    return (code in {"context_length_exceeded", "context_window_exceeded"}
            or bool(re.search(r"maximum context length|context (?:length|window).{0,80}(?:exceed|too (?:long|large))", message)))


def _reduced_context(messages, protected_messages=()):
    """Drop old whole messages once, never system data or original task content."""
    protected_ids = {id(item) for item in protected_messages}
    protected_ids.update(id(item) for item in messages if item.get("role") == "system")
    latest = next((item for item in reversed(messages) if item.get("role") == "user"), None)
    if latest is not None:
        protected_ids.add(id(latest))
    recent_answer = next((item for item in reversed(messages) if item.get("role") == "assistant"), None)
    if recent_answer is not None:
        protected_ids.add(id(recent_answer))
    removable = [item for item in messages if id(item) not in protected_ids]
    if not removable:
        return None
    # Provider token counts are not inferred from characters. One bounded retry
    # removes the older half of optional history; if still too large, fail closed.
    remove_ids = {id(item) for item in removable[:max(1, (len(removable) + 1) // 2)]}
    return [item for item in messages if id(item) not in remove_ids]



def _repair_common_latex_typos(text):
    """
    修复非常明确、低风险的 LaTeX / Markdown 笔误。
    不猜数学结论，只修格式字符。
    """
    if not isinstance(text, str) or not text:
        return text

    repaired = text

    # 下标：a\_{ij} -> a_{ij}
    repaired = re.sub(
        r"\\_\{([A-Za-z0-9,]+)\}",
        r"_{\1}",
        repaired
    )

    # a*{ij} -> a_{ij}
    repaired = re.sub(
        r"(?<![A-Za-z0-9])([A-Za-z])\*\{([A-Za-z0-9]{1,8})\}",
        r"\1_{\2}",
        repaired
    )

    # (a_{ij})*{5\times5} -> (a_{ij})_{5\times5}
    repaired = re.sub(
        r"(\))\*\{(\d+\s*\\times\s*\d+)\}",
        r"\1_{\2}",
        repaired
    )

    # a{ij} -> a_{ij}（只修邻接矩阵常见变量 a）
    repaired = re.sub(
        r"(?<![A-Za-z0-9_])a\{([A-Za-z0-9,]{1,8})\}",
        r"a_{\1}",
        repaired
    )

    # (a_{ij}){5\times5} -> (a_{ij})_{5\times5}
    repaired = re.sub(
        r"(\(a_\{ij\}\))\{(\d+\s*\\times\s*\d+)\}",
        r"\1_{\2}",
        repaired
    )

    # 模型偶尔会在公式边界旁插入 Markdown 强调星号：
    repaired = repaired.replace("$*", "$").replace("*$", "$")

    # 行首 "*a_{ij}" 这种不是正常列表，而是公式强调符残留。
    repaired = re.sub(
        r"(?m)^[ \t]*\*([A-Za-z](?:_\{[^}\n]+\})?)",
        r"\1",
        repaired
    )

    return repaired


def _strip_markdown_code_for_math_checks(text):
    """代码示例中的 $、下标、LaTeX 不属于数学公式渲染错误。"""
    value = re.sub(r"```[\s\S]*?```", " ", str(text or ""))
    return re.sub(r"`[^`\n]*`", " ", value)


def _backslash_math_delimiters_balanced(text):
    r"""与 $...$ 并行支持 MathJax 常用的 \( ... \) 和 \[ ... \]。"""
    tokens = re.findall(r"\\[\(\)\[\]]", text)
    stack = []
    matches = {r"\)": r"\(", r"\]": r"\["}
    for token in tokens:
        if token in (r"\(", r"\["):
            stack.append(token)
        elif not stack or stack.pop() != matches[token]:
            return False
    return not stack


def _math_delimiters_balanced(text):
    """
    检查 $...$ 与 $$...$$ 是否成对。
    这里只做格式体检，不尝试解释数学内容。
    """
    if not isinstance(text, str):
        return False

    text = _strip_markdown_code_for_math_checks(text)
    mode = None
    index = 0
    length = len(text)

    while index < length:
        char = text[index]

        # 跳过转义美元符号
        if char == "\\":
            index += 2
            continue

        if char != "$":
            index += 1
            continue

        is_double = (
            index + 1 < length
            and text[index + 1] == "$"
        )

        token = "$$" if is_double else "$"

        if mode is None:
            mode = token
        elif mode == token:
            mode = None
        else:
            # 在 $...$ 内遇到 $$，或反过来，都视为可疑。
            return False

        index += 2 if is_double else 1

    return mode is None



def _iter_math_segments(text):
    if not isinstance(text, str):
        return []

    segments = []
    index = 0
    length = len(text)

    while index < length:
        if text[index] == "\\":
            index += 2
            continue

        if text[index] != "$":
            index += 1
            continue

        is_double = index + 1 < length and text[index + 1] == "$"
        token = "$$" if is_double else "$"
        start = index + len(token)
        cursor = start

        while cursor < length:
            if text[cursor] == "\\":
                cursor += 2
                continue

            if text.startswith(token, cursor):
                segments.append((token, text[start:cursor]))
                index = cursor + len(token)
                break

            cursor += 1
        else:
            break

    return segments


def _has_naked_chinese_in_math(content):
    if not isinstance(content, str) or not content:
        return False

    scrubbed = re.sub(
        r"\\text\{[^{}]*\}",
        "",
        content
    )

    return bool(re.search(r"[\u4e00-\u9fff]", scrubbed))


def _remove_math_for_plaintext_checks(text):
    # 支持两套同样合法的 MathJax 定界符，避免把 \(a_{ij}\)
    # 等正确数学表达式误报为裸 LaTeX，再发起昂贵的重生成。
    plain = _strip_markdown_code_for_math_checks(text)
    plain = re.sub(r"\\\[[\s\S]*?\\\]", " ", plain)
    plain = re.sub(r"\\\([\s\S]*?\\\)", " ", plain)
    plain = re.sub(r"\$\$[\s\S]*?\$\$", " ", plain)
    plain = re.sub(r"\$(?!\$)(?:\\.|[^$\n])+\$", " ", plain)
    return plain


def _looks_like_broken_math(text):
    if not isinstance(text, str) or not text.strip():
        return True

    # 这是前端临时标记，绝不允许模型把它当作数学内容输出。
    if re.search(r"MATHPROTECTTOKEN\d+ENDTOKEN|DMATE_MATH_\d+_END", text):
        return True

    suspicious_patterns = (
        r"\\_\{",          # a\_{ij}
        r"\*\{[^}\n]+\}",  # a*{ij} / )*{5\times5}
        r"\$\*",
        r"\*\$",
    )

    if any(re.search(pattern, _strip_markdown_code_for_math_checks(text))
           for pattern in suspicious_patterns):
        return True

    if not _math_delimiters_balanced(text):
        return True

    stripped = _strip_markdown_code_for_math_checks(text)
    if not _backslash_math_delimiters_balanced(stripped):
        return True

    # begin/end 必须成对，但不要扫描 fenced code 块中的示例。
    environments = re.findall(r"\\(begin|end)\{([A-Za-z*]+)\}", stripped)
    env_stack = []
    for kind, name in environments:
        if kind == "begin":
            env_stack.append(name)
        elif not env_stack or env_stack.pop() != name:
            return True
    if env_stack:
        return True

    # 分段定义被错误压成一行：
    # 例如 a_{ij}=\{1, 条件, 0, \text{否则}\}
    pseudo_piecewise = re.search(
        r"=\s*\\?\{[^$\n]{0,240}(?:否则|otherwise)[^$\n]{0,80}",
        stripped,
        flags=re.IGNORECASE
    )

    if pseudo_piecewise and r"\begin{cases}" not in text:
        return True

    # 更具体地识别邻接矩阵等“1/0/否则”定义被摊成一行的情况。
    flattened_condition = re.search(
        r"(?:[A-Za-z]_\{[^}]+\})\s*="
        r"[^$]{0,300}(?:^|[^0-9])1(?:[^0-9]|$)"
        r"[^$]{0,300}(?:^|[^0-9])0(?:[^0-9]|$)"
        r"[^$]{0,300}否则",
        text,
        flags=re.DOTALL
    )

    if flattened_condition and r"\begin{cases}" not in text:
        return True

    plain_text = _remove_math_for_plaintext_checks(text)

    # 去掉代码块/行内代码后，普通正文里不应残留裸 LaTeX。
    plain_for_latex = re.sub(
        r"```[\s\S]*?```|`[^`\n]*`",
        "",
        plain_text
    )

    if re.search(
        r"\\(?:begin|end|frac|sqrt|to|rightarrow|Rightarrow|xrightarrow|operatorname|binom)\b",
        plain_for_latex
    ):
        return True

    if re.search(
        r"(?<![A-Za-z0-9])"
        r"[A-Za-z](?:_\{[^}\n]{1,30}\}|_[A-Za-z0-9]{1,12})",
        plain_for_latex
    ):
        return True

    # a_{ij}= 被放在普通文本中，后面才另起数学块。
    if re.search(
        r"(?m)^[ \t]*a_\{ij\}\s*=\s*$",
        plain_text
    ):
        return True

    # 邻接矩阵维数漏掉下标符号。
    if re.search(
        r"A\s*=\s*\(a_\{ij\}\)\s*\{\d+\s*\\times\s*\d+\}",
        text
    ):
        return True

    if "\x08" in text or "\x0c" in text:
        return True

    return False



def _fallback_math_to_readable_text(text):
    """
    如果 LaTeX 结构损坏且自动重生成失败，
    将常见数学标记转成可读纯文本，避免整次对话被打断。
    """
    if not isinstance(text, str):
        return ""

    value = _repair_common_latex_typos(text)

    replacements = (
        (r"\begin{cases}", "\n"),
        (r"\end{cases}", "\n"),
        (r"\left", ""),
        (r"\right", ""),
        (r"\times", "×"),
        (r"\cdot", "·"),
        (r"\leq", "≤"),
        (r"\le", "≤"),
        (r"\geq", "≥"),
        (r"\ge", "≥"),
        (r"\neq", "≠"),
        (r"\rightarrow", "→"),
        (r"\Rightarrow", "⇒"),
        (r"\in", "∈"),
    )

    for old, new in replacements:
        value = value.replace(old, new)

    value = re.sub(
        r"\\text\{([^{}]*)\}",
        r"\1",
        value
    )

    value = value.replace("$$", "")
    value = value.replace("$", "")
    value = value.replace(r"\\", "\n")

    value = re.sub(
        r"\\(?:displaystyle|quad|qquad)",
        " ",
        value
    )
    value = re.sub(r"[ \t]{2,}", " ", value)
    value = re.sub(r"\n{3,}", "\n\n", value)

    return value.strip()


def _text_provider_configs(preferred_provider=None):
    """The configured DeepSeek text provider; no third-party competition gateway."""
    if not DEEPSEEK_API_KEY:
        return []
    return [{
        "id": "deepseek",
        "name": "DeepSeek",
        "url": DEEPSEEK_API_URL,
        "api_key": DEEPSEEK_API_KEY,
        "model": DEEPSEEK_CHAT_MODEL,
    }]


def _reasoning_effort_for_context(teaching_context):
    """生成题目单独控制推理预算；解题仍按难度决定思考强度。"""
    context = teaching_context or {}
    # 只有 high 可以作为显式覆盖；历史记录携带 max 也无法启用。
    if context.get("mode") != "exercise":
        override = str(context.get("reasoning_effort_override") or "").lower()
        if override == "high":
            return "high"
    if context.get("mode") == "exercise":
        override = context.get("generation_reasoning_effort")
        if override in ("none", "high"):
            return override
    return "high" if str(context.get("difficulty", "")).strip() in ("中等", "困难") else "none"


def _build_text_payload(provider, messages, reasoning_effort="none", max_tokens=None):
    effort = str(reasoning_effort or "none").strip().lower()
    # 请求层最后一道保险：调用者即使直接传 max，也只能发 high。
    if effort == "max":
        effort = "high"
    if effort not in ("none", "high"):
        effort = "none"

    if max_tokens is not None:
        token_limit = int(max_tokens)
    elif effort == "high":
        token_limit = MEDIUM_MAX_OUTPUT_TOKENS
    else:
        token_limit = MAX_OUTPUT_TOKENS

    payload = {
        "model": provider["model"],
        "messages": messages,
        "max_tokens": token_limit,
        "stream": False,
    }

    if effort == "high":
        payload["thinking"] = {"type": "enabled"}
        payload["reasoning_effort"] = "high"
    else:
        payload["thinking"] = {"type": "disabled"}

    return payload




def _provider_request_timeout(provider, reasoning_effort, default_timeout):
    """Keep the existing DeepSeek timeout and response handling."""
    return default_timeout


# 每个工作线程独立保持文本 API 的 HTTP 连接；避免每次完成一次
# 普通聊天或出题重试都重复 TLS 握手。Vision/OCR 请求路径不改。
_TEXT_HTTP_LOCAL = threading.local()


def _text_http_session():
    session = getattr(_TEXT_HTTP_LOCAL, "session", None)
    if session is None:
        session = requests.Session()
        _TEXT_HTTP_LOCAL.session = session
    return session


def _read_text_sse(response, on_delta, cancelled=None):
    """Read one complete OpenAI-compatible public-answer stream.

    Reasoning and tool-call fields never enter the callback or assembled answer.
    A dropped connection cannot masquerade as a completed short response.
    """
    chunks, usage, finish_reason = [], None, None
    saw_done = False
    stop_watcher = threading.Event()

    def watch_cancel():
        while not stop_watcher.wait(.1):
            if cancelled is not None and cancelled():
                try:
                    response.close()
                except Exception:
                    pass
                return

    if cancelled is not None:
        threading.Thread(target=watch_cancel, daemon=True).start()
    response.encoding = "utf-8"
    data_lines = []

    def events():
        # requests' larger default chunk can delay small text deltas. iter_lines
        # still joins split UTF-8/network chunks before yielding an SSE line.
        for line in response.iter_lines(chunk_size=1, decode_unicode=True):
            if cancelled is not None and cancelled():
                raise requests.ConnectionError("text_stream_cancelled")
            if isinstance(line, bytes):
                line = line.decode("utf-8")
            if line == "":
                if data_lines:
                    yield "\n".join(data_lines)
                    data_lines.clear()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip(" "))
        if data_lines:
            yield "\n".join(data_lines)

    try:
        for event in events():
            if cancelled is not None and cancelled():
                raise requests.ConnectionError("text_stream_cancelled")
            if event.strip() == "[DONE]":
                saw_done = True
                break
            try:
                payload = json.loads(event)
            except (ValueError, TypeError) as exc:
                raise requests.ConnectionError("invalid_text_sse_event") from exc
            if not isinstance(payload, dict) or payload.get("error"):
                raise requests.ConnectionError("text_sse_provider_error")
            if isinstance(payload.get("usage"), dict):
                usage = payload["usage"]
            choices = payload.get("choices")
            if not isinstance(choices, list):
                continue
            choice = next((item for item in choices if isinstance(item, dict)
                           and item.get("index", 0) == 0), None)
            if choice is None:
                continue
            delta = choice.get("delta")
            content = delta.get("content") if isinstance(delta, dict) else None
            if isinstance(content, str) and content:
                if finish_reason is not None:
                    raise requests.ConnectionError("text_sse_content_after_finish")
                chunks.append(content)
                on_delta(content)
            reason = choice.get("finish_reason")
            if reason is not None:
                finish_reason = reason
        if cancelled is not None and cancelled():
            raise requests.ConnectionError("text_stream_cancelled")
        if not saw_done or finish_reason not in ("stop", "length"):
            raise requests.ConnectionError("incomplete_text_sse_stream")
        return {"choices": [{"message": {"content": "".join(chunks)},
                              "finish_reason": finish_reason}], "usage": usage or {}}
    finally:
        stop_watcher.set()


def _request_text_completion(
    messages,
    retries=2,
    reasoning_effort="none",
    max_tokens=None,
    preferred_provider=None,
    timeout=(10, 60),
    response_format=None,
    cancelled=None,
    protected_messages=None,
    on_delta=None,
):
    """
    调用文本模型。

    通过 DeepSeek 完成文本请求，保留原有的错误处理、重试与思考强度策略。
    """
    if response_format is not None and response_format != {"type": "json_object"}:
        raise ValueError("Unsupported text response format")
    # 即使上层意外传入旧版 max，也不得写入 provider 请求与日志。
    if str(reasoning_effort or "").lower() == "max":
        reasoning_effort = "high"
    providers = _text_provider_configs(preferred_provider)
    if not providers:
        return {
            "ok": False,
            "error": "AI 服务尚未完成配置，请联系管理员。",
        }

    last_status = None
    last_error = None
    saw_empty_body = False
    context_reduced = False
    public_delta_sent = False

    def publish_delta(piece):
        nonlocal public_delta_sent
        if cancelled is not None and cancelled():
            raise requests.ConnectionError("text_stream_cancelled")
        public_delta_sent = True
        on_delta(piece)

    for provider_index, provider in enumerate(providers):
        # 单一 DeepSeek 线路保留原有重试次数。
        is_last = provider_index == len(providers) - 1
        attempts = max(1, retries + 1)
        if not is_last:
            attempts = 1

        provider_timeout = _provider_request_timeout(
            provider,
            reasoning_effort,
            timeout,
        )

        payload = _build_text_payload(
            provider,
            messages,
            reasoning_effort=reasoning_effort,
            max_tokens=max_tokens,
        )
        if response_format is not None:
            payload["response_format"] = dict(response_format)
        if callable(on_delta):
            payload["stream"] = True
        headers = {
            "Authorization": f"Bearer {provider['api_key']}",
            "Content-Type": "application/json",
        }

        for attempt in range(attempts):
            response = None
            try:
                mode_text = {
                    "high": "high 思考",
                }.get(reasoning_effort, "非思考")
                print(
                    f"正在调用{provider['name']} "
                    f"{provider['model']}（{mode_text}，"
                    f"第 {attempt + 1}/{attempts} 次）"
                )

                call_start = time.monotonic()
                if cancelled is not None and cancelled():
                    return {"ok": False, "cancelled": True}
                response = _text_http_session().post(
                    provider["url"],
                    headers=headers,
                    json=payload,
                    timeout=provider_timeout,
                    **({"stream": True} if callable(on_delta) else {}),
                )
                elapsed = time.monotonic() - call_start
                print(f"{provider['name']} API耗时 {elapsed:.2f}s；HTTP {response.status_code}")
                last_status = response.status_code

                if _context_capacity_error(response):
                    reduced = None if context_reduced else _reduced_context(
                        payload["messages"], protected_messages or ()
                    )
                    if reduced is None:
                        return {"ok": False, "status_code": response.status_code,
                                "context_length_exceeded": True,
                                "error": "当前题目及必要上下文超过模型容量，请拆分题目后重试；系统未截断题目条件。"}
                    context_reduced = True
                    payload["messages"] = reduced
                    if cancelled is not None and cancelled():
                        return {"ok": False, "cancelled": True}
                    print("模型明确返回上下文容量不足，移除较早的完整历史后仅重试一次。")
                    if callable(getattr(response, "close", None)):
                        response.close()
                    response = _text_http_session().post(
                        provider["url"], headers=headers, json=payload, timeout=provider_timeout,
                        **({"stream": True} if callable(on_delta) else {}),
                    )
                    last_status = response.status_code
                    if _context_capacity_error(response):
                        return {"ok": False, "status_code": response.status_code,
                                "context_length_exceeded": True,
                                "error": "当前题目及必要上下文超过模型容量，请拆分题目后重试；系统未截断题目条件。"}

                if response.status_code in RETRYABLE_STATUS:
                    if attempt < attempts - 1:
                        wait_seconds = (2 ** attempt) + random.uniform(0, 0.4)
                        print(
                            f"{provider['name']} 暂时不可用，"
                            f"HTTP {response.status_code}，"
                            f"{wait_seconds:.1f} 秒后重试"
                        )
                        time.sleep(wait_seconds)
                        continue
                    break

                if not response.ok:
                    print(
                        f"{provider['name']} 请求失败："
                        f"HTTP {response.status_code}；"
                        f"响应内容：{response.text[:500]}"
                    )
                    break

                try:
                    content_type = str(getattr(response, "headers", {}).get("Content-Type", "")).lower()
                    result = (_read_text_sse(response, publish_delta, cancelled)
                              if callable(on_delta) and "text/event-stream" in content_type
                              else response.json())
                except ValueError as exc:
                    last_error = exc
                    print(
                        f"{provider['name']} 返回内容解析失败：{repr(exc)}"
                    )
                    break

                if "error" in result:
                    print(
                        f"{provider['name']} API 返回错误："
                        f"{result['error']}"
                    )
                    break

                choices = result.get("choices")
                if not choices:
                    print(
                        f"{provider['name']} 返回缺少 choices：{result}"
                    )
                    break

                choice = choices[0] if isinstance(choices[0], dict) else {}
                message = choice.get("message", {})
                content = message.get("content") if isinstance(message, dict) else None

                if not isinstance(content, str) or not content.strip():
                    reasoning_content = (
                        message.get("reasoning_content")
                        if isinstance(message, dict)
                        else None
                    )
                    usage = result.get("usage") if isinstance(result.get("usage"), dict) else {}
                    print(
                        f"{provider['name']} 返回正文为空；"
                        f"reasoning_len="
                        f"{len(reasoning_content) if isinstance(reasoning_content, str) else 0}；"
                        f"finish_reason={choice.get('finish_reason')}；"
                        f"completion_tokens={usage.get('completion_tokens', '未知')}；"
                        f"token_limit={payload.get('max_tokens', '未指定')}"
                    )
                    saw_empty_body = True
                    break

                if cancelled is not None and cancelled():
                    return {"ok": False, "cancelled": True}
                if callable(on_delta) and "text/event-stream" not in content_type:
                    # Compatibility for a gateway that returns complete JSON.
                    publish_delta(content)

                return {
                    "ok": True,
                    "choice": choice,
                    "content": content.strip(),
                    "provider_id": provider["id"],
                    "provider_name": provider["name"],
                    "model": provider["model"],
                }

            except requests.exceptions.Timeout as exc:
                last_error = exc
                if cancelled is not None and cancelled():
                    return {"ok": False, "cancelled": True}
                print(f"{provider['name']} 请求超时（耗时 {time.monotonic() - call_start:.2f}s）：{repr(exc)}")
                if attempt < attempts - 1 and not public_delta_sent:
                    wait_seconds = (2 ** attempt) + random.uniform(0, 0.4)
                    time.sleep(wait_seconds)
                    continue
                break

            except requests.exceptions.ConnectionError as exc:
                last_error = exc
                if cancelled is not None and cancelled():
                    return {"ok": False, "cancelled": True}
                print(f"{provider['name']} 网络连接异常：{repr(exc)}")
                if attempt < attempts - 1 and not public_delta_sent:
                    wait_seconds = (2 ** attempt) + random.uniform(0, 0.4)
                    time.sleep(wait_seconds)
                    continue
                break

            except requests.exceptions.RequestException as exc:
                last_error = exc
                if cancelled is not None and cancelled():
                    return {"ok": False, "cancelled": True}
                print(f"{provider['name']} 请求异常：{repr(exc)}")
                break

            except Exception as exc:
                last_error = exc
                if cancelled is not None and cancelled():
                    return {"ok": False, "cancelled": True}
                print(f"{provider['name']} 未知异常：{repr(exc)}")
                break
            finally:
                if response is not None and callable(getattr(response, "close", None)):
                    try:
                        response.close()
                    except Exception:
                        pass

        if public_delta_sent:
            break
        if provider_index < len(providers) - 1:
            print(
                f"{provider['name']} 当前不可用，自动切换到"
                f"{providers[provider_index + 1]['name']}。"
            )

    if saw_empty_body:
        return {
            "ok": False,
            "empty_body": True,
            "error": "AI 只生成了内部推理，未输出解答正文。",
        }

    if last_status is not None:
        return {
            "ok": False,
            "status_code": last_status,
            "error": _friendly_http_error(last_status),
        }

    if isinstance(last_error, requests.exceptions.Timeout):
        return {
            "ok": False,
            "error": "AI 服务响应时间过长，请稍后重新发送。",
        }

    if isinstance(last_error, requests.exceptions.ConnectionError):
        return {
            "ok": False,
            "error": "暂时无法连接 AI 服务，请检查网络后重试。",
        }

    return {
        "ok": False,
        "error": "AI 服务暂时不可用，请稍后重试。",
    }


def _regenerate_broken_math_answer(
    final_messages,
    broken_content,
    preferred_provider=None,
    reasoning_effort="none",
    cancelled=None,
    return_catalog_graph=False,
):
    """
    仅在答案数学格式损坏时额外重生成一次。
    优先沿用刚才成功的供应路径；该路径失效时仍可自动回退。
    """
    repair_instruction = (
        "你上一条回答中的 Markdown/LaTeX 格式损坏了。"
        "请完整重写上一条回答，保持原来的数学含义、教学方式和答案内容，"
        "不要提到‘格式修复’或这条指令。"
        "严格使用标准 MathJax LaTeX：行内 $...$，独立公式 $$...$$；"
        "下标只用 _{...}；所有‘若……否则……’的条件定义必须使用多行 cases；"
        "整个 a_{ij}=\\begin{cases}...\\end{cases} 必须放在同一对 $$ 中；"
        "矩阵维数写成 $A=(a_{ij})_{5\\times5}$，中文‘满足/其中’放在公式外；"
        "禁止把 a_{ij}={1, 条件, 0, 否则} 摊成一行；"
        "禁止使用星号代替下标，禁止出现 a*{ij}、$*、*a*{ij}。"
        "输出前检查所有美元符号、花括号和 begin/end 是否成对。"
    )

    retry_messages = list(final_messages)
    retry_messages.append({
        "role": "assistant",
        "content": broken_content,
    })
    retry_messages.append({
        "role": "user",
        "content": repair_instruction,
    })

    result = _request_text_completion(
        retry_messages,
        retries=0,
        reasoning_effort=reasoning_effort,
        preferred_provider=preferred_provider,
        protected_messages=_current_task_messages(final_messages) + retry_messages[len(final_messages):],
        cancelled=cancelled,
    )
    if not result.get("ok"):
        print("数学格式重生成失败：所有可用文本路径均失败")
        return None

    content, catalog_graph = split_catalog_answer(result.get("content", ""))
    repaired = _repair_common_latex_typos(content)

    if _looks_like_broken_math(repaired):
        print("数学格式重生成后仍检测到异常")
        return None

    print("数学格式异常已自动重生成")
    return (repaired, catalog_graph) if return_catalog_graph else repaired


def _continue_truncated_answer(
    api_messages,
    partial_content,
    preferred_provider=None,
    reasoning_effort="none",
    cancelled=None,
    on_delta=None,
    require_complete=False,
):
    """当模型因为输出长度限制截断时，最多自动续写一次并拼接完整答案。"""
    content = str(partial_content or "").strip()
    if not content:
        return content

    messages = list(api_messages)
    messages.append({
        "role": "assistant",
        "content": content,
    })

    current_provider = preferred_provider

    for _round in range(MAX_CONTINUATION_ROUNDS):
        if cancelled is not None and cancelled():
            return None if require_complete else content
        messages.append({
            "role": "user",
            "content": (
                "上一条回答因为输出长度限制被截断了。请只从截断处继续，"
                "不要从头重复，不要添加新的开场白；保持原来的 Markdown/LaTeX 格式，"
                "直到把原本要回答的内容完整结束。"
            ),
        })

        continuation_started = False
        # A private catalog suffix may be split by the output budget. Joining
        # that JSON/marker with a new line would corrupt it and could expose a
        # partial marker; ordinary answer continuations retain their separator.
        catalog_tail = CATALOG_GRAPH_OPEN in content or any(
            content.endswith(CATALOG_GRAPH_OPEN[:length])
            for length in range(2, len(CATALOG_GRAPH_OPEN))
        )
        separator = "" if catalog_tail else "\n"

        def publish_continuation(piece):
            nonlocal continuation_started
            if not continuation_started:
                if separator:
                    on_delta(separator)
                continuation_started = True
            on_delta(piece)

        result = _request_text_completion(
            messages,
            retries=0,
            reasoning_effort=reasoning_effort,
            preferred_provider=current_provider,
            protected_messages=_current_task_messages(api_messages) + messages[len(api_messages):],
            cancelled=cancelled,
            on_delta=publish_continuation if callable(on_delta) else None,
        )
        if not result.get("ok"):
            print("长回答自动续写失败：所有可用文本路径均失败")
            if require_complete:
                return None
            break

        piece = str(result.get("content", "") or "").strip()
        if not piece:
            if require_complete:
                return None
            break

        content = content.rstrip() + separator + piece
        current_provider = result.get("provider_id") or current_provider

        choice = result.get("choice") or {}
        if choice.get("finish_reason") != "length":
            break
        if require_complete and _round == MAX_CONTINUATION_ROUNDS - 1:
            return None

        messages.append({
            "role": "assistant",
            "content": piece,
        })

    return content.strip()


def _friendly_http_error(status_code):
    """把常见 HTTP 错误转换为用户可读的中文提示。"""
    if status_code == 400:
        return "AI 请求内容有误，请稍后重新发送。"
    if status_code in (401, 403):
        return "AI 服务配置异常，请联系管理员。"
    if status_code == 402:
        return "AI 服务当前不可用，请联系管理员检查账户状态。"
    if status_code == 429:
        return "当前访问人数较多，请稍后再试。"
    if status_code in (500, 502, 503, 504):
        return "AI 服务暂时繁忙，请稍后再试。"
    return "AI 服务暂时出现异常，请稍后再试。"


def ask_ai(messages, retries=2, teaching_context=None, *, on_delta=None, cancelled=None):
    result = _ask_ai(messages, retries, teaching_context, on_delta=on_delta, cancelled=cancelled)
    return localize_error_payload(result, (teaching_context or {}).get("response_language"))


def _ask_ai(messages, retries=2, teaching_context=None, *, on_delta=None, cancelled=None):
    """
    使用 DeepSeek 生成文本回复。
    简单请求关闭思考；中等和困难题均使用 high 思考。
    """
    if cancelled is not None and cancelled():
        return {"ok": False, "cancelled": True}
    if ASK_AI_MOCK:
        return _success("""这是一条模拟回复。

提示：这道题可以先判断它属于哪个离散数学知识点，再尝试写出第一步需要构造的数学对象。

例如矩阵可以正常显示为：

$$
\\begin{bmatrix}
1 & 2 \\\\
3 & 4
\\end{bmatrix}
$$
""")

    if not DEEPSEEK_API_KEY:
        print("AI API 配置错误：DEEPSEEK_API_KEY 未设置")
        return _failure("AI 服务尚未完成配置，请联系管理员。")

    context = teaching_context or {}
    semantic = context.get("semantic_math")
    try:
        clean_messages = _trim_messages(messages, confirmed=isinstance(semantic, dict) and semantic.get("user_confirmed") is True)
    except ValueError as exc:
        return _failure(str(exc))
    if not clean_messages:
        return _failure("没有检测到有效的消息内容。")

    response_language = normalize_language(context.get("response_language"))
    base_prompt = SYSTEM_PROMPT
    if response_language == "en":
        base_prompt = base_prompt.replace("- 使用中文回答。", "- Respond in English.")
    system_content = base_prompt + teaching_prompt(context) + proof_writing_prompt(response_language)
    if context.get("semantic_math"):
        from graph_semantic_solver import semantic_math_prompt
        system_content += semantic_math_prompt(context["semantic_math"])
    if context.get("mode") == "full_solution":
        reference = context.get("solution_reference_answer")
        reference = reference.strip() if isinstance(reference, str) else ""
        if 0 < len(reference) <= MAX_REFERENCE_ANSWER_CHARS:
            # 参考答案源于出题时的本地缓存，未经独立证明，必须复核。
            system_content += (
                "\n【本题生成时保存的参考答案（可能有误，仅供交叉核对）】\n"
                + reference + "\n【参考答案结束】\n"
                "你必须独立推导并检查是否与参考答案一致。"
                "如果发现参考答案错误，应明确纠正，不能迎合错误答案。"
                "学生要求完整解析：逐小问给结论和必要证明或计算步骤，"
                "最后输出清晰的最终答案，禁止只输出内部思考。"
            )
    if response_language == "en":
        system_content += """\n\n[Response language]\nRespond in natural English throughout explanations, headings, exercise statements, feedback and follow-up questions. The Chinese instructions and canonical topic names above are internal guidance, not a request for Chinese output. Preserve mathematical notation, source quotations, user data, and exact machine-readable markers such as [[WRONGBOOK_ANSWER]] and [[ANSWER_ONLY]]. Only switch language when the user explicitly asks. Use English for mixed-language requests by default.\n"""
    source_graph = context.get("question_graph")
    source_pair = source_graph.get("sources") if isinstance(source_graph, dict) else None
    source_question = source_pair.get("question") if isinstance(source_pair, dict) else ""
    source_question = source_question if isinstance(source_question, str) else ""
    inline_catalog = context.get("mode") == "exercise" or (
        context.get("context_scope") != "conversation" and len(source_question.strip()) >= 5
    )
    if inline_catalog:
        # This adds metadata to the existing generation, not a second model
        # request. The semantic module is imported only for an actual task.
        from classification_semantic import catalog_answer_prompt
        system_content += catalog_answer_prompt()
        if context.get("mode") != "exercise":
            system_content += (
                "\n【本次图谱归类绑定的原始题干】\n"
                + json.dumps({"question": source_question}, ensure_ascii=False)
                + "\nquestion 引用必须逐字来自此题干；solution 引用只来自你本次实际输出的解答正文。"
                "历史回答与当前简短追问不能替换此题干，也不算本次解答来源。"
            )
    public_on_delta = on_delta
    delta_filter = CatalogAnswerDeltaFilter(public_on_delta) if callable(public_on_delta) else None
    on_delta = delta_filter.feed if delta_filter is not None else None
    api_messages = [
        {"role": "system", "content": system_content}
    ] + clean_messages

    reasoning_effort = _reasoning_effort_for_context(teaching_context)
    if reasoning_effort == "high":
        # high 同时用于中等与困难题；难度与思考强度是两个独立字段。
        detected_difficulty = str(context.get("difficulty") or "未确定")
        source = "用户指定" if context.get("reasoning_effort_override") else "自动选择"
        print(f"解题配置：题目难度={detected_difficulty}；思考强度={reasoning_effort}（{source}）。")

    is_full_solution = context.get("mode") == "full_solution"
    # 普通聊天的旧重试策略不变；完整解答避免在 high 超时后自动重复数轮。
    result = _request_text_completion(
        api_messages,
        retries=0 if is_full_solution else retries,
        reasoning_effort=reasoning_effort,
        protected_messages=_current_task_messages(clean_messages),
        on_delta=on_delta,
        cancelled=cancelled,
    )
    if result.get("cancelled") or cancelled is not None and cancelled():
        return {"ok": False, "cancelled": True}
    if is_full_solution and not result.get("ok") and (
        result.get("empty_body") or result.get("status_code") in (429, 500, 502, 503, 504)
        or not result.get("status_code")
    ):
        # 只补救一次：关闭 thinking 以强制留下可呈现的正文。
        print("完整解析首次无有效正文，尝试一次非思考模式恢复。")
        # 首次 high 推理只返回 reasoning_content 时，明确要求恢复一份可展示的
        # 最终解答（不是继续推理），避免再次用同一提示生成空正文。
        recovery_messages = list(api_messages) + [{
            "role": "user",
            "content": (
                "上一轮没有产生可展示的最终答案。现在请直接给出本题的最终解答正文，"
                "逐小问给出结论、必要证明和验算；不要输出内部推理、过程说明或道歉。"
                "使用规范数学公式并确保所有公式定界符闭合。"
                "答案可以精炼，但不能省略关键推导。"
            ),
        }]
        if delta_filter is not None:
            # Recovery is a replacement response, so a failed draft's private
            # suffix state must not hide the replacement's public text.
            delta_filter = CatalogAnswerDeltaFilter(public_on_delta)
            on_delta = delta_filter.feed
        fallback = _request_text_completion(
            recovery_messages,
            retries=0,
            reasoning_effort="none",
            max_tokens=min(MAX_OUTPUT_TOKENS, 5000),
            timeout=(8, 45),
            protected_messages=_current_task_messages(api_messages) + recovery_messages[len(api_messages):],
            cancelled=cancelled,
            on_delta=on_delta,
        )
        if fallback.get("ok"):
            result = fallback
        if fallback.get("cancelled") or cancelled is not None and cancelled():
            return {"ok": False, "cancelled": True}
    if not result.get("ok"):
        return _failure(
            result.get("error")
            or "AI 服务暂时不可用，请稍后重试。"
        )

    choice = result.get("choice") or {}
    content = str(result.get("content", "") or "").strip()
    provider_id = result.get("provider_id")

    # 练习出题由 /chat 统一限制为最多两次候选生成。不能在 AI 层暗中
    # 自动续写/重生成，否则两次候选可能变成 4~6 次昂贵的网络调用。
    is_exercise_generation = (teaching_context or {}).get("mode") == "exercise"
    private_suffix_started = CATALOG_GRAPH_OPEN[:-2] in content
    if choice.get("finish_reason") == "length" and not private_suffix_started:
        if is_exercise_generation:
            print("练习生成输出截断，交由出题校验流程处理。")
            return _failure("出题内容被截断，请重新生成。")
        print("检测到回答达到输出长度上限，自动继续生成。")
        content = _continue_truncated_answer(
            api_messages,
            content,
            preferred_provider=provider_id,
            reasoning_effort="none" if is_full_solution else reasoning_effort,
            cancelled=cancelled,
            on_delta=on_delta,
            # Buffered image/exact-answer requests and legacy JSON callers must
            # not save a truncated response as complete either.
            require_complete=True,
        )
        if cancelled is not None and cancelled():
            return {"ok": False, "cancelled": True}
        if content is None:
            return _failure("AI 回答未完整结束，请重新发送。")

    content, catalog_graph = split_catalog_answer(content)
    if not content.strip():
        return _failure("AI 服务没有生成有效回答，请重新发送。")
    content = _repair_common_latex_typos(content)

    if _looks_like_broken_math(content) and not is_exercise_generation:
        print("检测到无法由本地规则直接修复的数学格式异常，尝试一次重写。")
        regenerated = _regenerate_broken_math_answer(
            api_messages,
            content,
            preferred_provider=provider_id,
            reasoning_effort="none" if is_full_solution else reasoning_effort,
            cancelled=cancelled,
            return_catalog_graph=True,
        )
        if cancelled is not None and cancelled():
            return {"ok": False, "cancelled": True}

        if regenerated:
            if isinstance(regenerated, tuple):
                content, catalog_graph = regenerated
            else:
                # Compatibility with callers replacing the repair helper: an
                # unstructured replacement cannot carry the old draft's graph.
                content, catalog_graph = regenerated, None
        else:
            print(
                "数学格式自动重生成未成功，"
                "已降级为可读文本，避免中断当前对话。"
            )
            content = _fallback_math_to_readable_text(content)
            catalog_graph = None
            if not content:
                return _failure("AI 服务没有生成有效回答，请重新发送。")

    if is_exercise_generation and _looks_like_broken_math(content):
        print("练习生成数学格式异常，交由受限出题纠偏处理。")
        return _failure("生成题目的数学格式不完整，请重新生成。")

    print(
        f"AI 调用成功：{result.get('provider_name', '未知路径')} / "
        f"{result.get('model', '')}"
    )
    if delta_filter is not None:
        delta_filter.finish()
    result = _success(content)
    if catalog_graph is not None:
        result["catalog_graph"] = catalog_graph
    return result

def _guess_image_mime(raw):
    """根据文件头判断 Qwen Vision 支持的图片 MIME。"""
    if not isinstance(raw, (bytes, bytearray)) or not raw:
        return None

    data = bytes(raw[:16])

    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"

    return None



def _request_qwen_completion(payload, headers, timeout=(10, 120), wall_deadline=None):
    """Call DashScope in SSE mode and reconstruct the OpenAI-compatible result."""
    request_payload = dict(payload)
    request_payload["stream"] = True
    response, status_code = None, None
    failure_phase = "request_start"
    content_parts, reasoning_parts = [], []
    finish_reason, usage = None, None
    returned_model, system_fingerprint = None, None
    is_sse = saw_event = saw_done = False
    stream_lines_received = sse_events_received = 0
    wall_deadline_exceeded = incomplete_stream = False
    request_started = False

    def check_deadline():
        nonlocal wall_deadline_exceeded
        if wall_deadline is not None:
            remaining = wall_deadline-time.monotonic()
            if remaining <= 0:
                wall_deadline_exceeded = True
                raise TimeoutError("vision_wall_deadline")
            return remaining
        return None

    try:
        check_deadline()
        effective_timeout = timeout
        if wall_deadline is not None:
            # Requests' (connect, read) tuple alone can grant a fresh full
            # read window after uploading. urllib3 total reduces that window
            # by connection/upload elapsed time. DNS and repeated socket reads
            # still need cooperative checks; this is not a preemptive timer.
            from urllib3.util import Timeout as TransportTimeout
            connect, read = timeout if isinstance(timeout, tuple) else (timeout, timeout)
            effective_timeout = TransportTimeout(
                total=check_deadline(), connect=connect, read=read)
        # post(stream=True) includes connecting, TLS and waiting for headers.
        # Record that boundary without guessing which of those steps failed.
        failure_phase = "response_headers"
        request_started = True
        response = requests.post(
            API_URL, headers=headers, json=request_payload,
            timeout=effective_timeout, stream=True, allow_redirects=False
        )
        status_code = int(getattr(response, "status_code", 0) or 0)
        check_deadline()
        ok = bool(getattr(response, "ok", 200 <= status_code < 300))
        failure_phase = "response_body"
        if not ok or 300 <= status_code < 400:
            error_text = str(getattr(response, "text", "") or "")
            check_deadline()
            return status_code, error_text, None

        # Compatibility path for mocked responses and gateways ignoring stream=true.
        content_type = str((getattr(response, "headers", None) or {}).get("Content-Type", ""))
        if (not callable(getattr(response, "iter_lines", None))
                or "application/json" in content_type.lower()):
            try:
                result = response.json()
                check_deadline()
                return status_code, "", result
            except ValueError:
                # Requests' JSONDecodeError is also a RequestException;
                # malformed JSON is an output failure, not a network failure.
                return status_code, "", None
            except (requests.RequestException, TimeoutError):
                raise
            except Exception:
                return status_code, "", None

        # SSE is always UTF-8, including text/event-stream without a charset.
        # Requests otherwise decodes that legal header as ISO-8859-1.
        response.encoding = "utf-8"
        failure_phase = "sse_stream"
        is_sse = True
        for raw_line in response.iter_lines(decode_unicode=True):
            stream_lines_received += 1
            check_deadline()
            if raw_line is None:
                continue
            line = raw_line.decode("utf-8", errors="replace").strip() if isinstance(raw_line, bytes) else str(raw_line).strip()
            if not line or line.startswith(":") or not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                saw_done = True
                break
            if not data:
                continue
            try:
                chunk = json.loads(data)
            except (TypeError, ValueError, json.JSONDecodeError):
                continue
            if not isinstance(chunk, dict):
                continue
            saw_event = True
            sse_events_received += 1
            returned_model = chunk.get("model") or returned_model
            system_fingerprint = chunk.get("system_fingerprint") or system_fingerprint
            if isinstance(chunk.get("usage"), dict):
                usage = chunk["usage"]
            for choice in chunk.get("choices") or []:
                if not isinstance(choice, dict):
                    continue
                delta = choice.get("delta") or {}
                if not isinstance(delta, dict):
                    delta = {}
                piece = delta.get("content")
                if isinstance(piece, str):
                    content_parts.append(piece)
                elif isinstance(piece, list):
                    for part in piece:
                        if isinstance(part, dict) and isinstance(part.get("text"), str):
                            content_parts.append(part["text"])
                reasoning = delta.get("reasoning_content")
                if isinstance(reasoning, str):
                    reasoning_parts.append(reasoning)
                if choice.get("finish_reason") is not None:
                    finish_reason = choice.get("finish_reason")

        check_deadline()
        if saw_event and not saw_done and finish_reason is None:
            # A valid JSON prefix/object is still not a completed SSE response.
            # Preserve it only as audit evidence, never as a graph result.
            incomplete_stream = True
            raise requests.ConnectionError("vision_incomplete_sse_stream")
        if not saw_event:
            failure_phase = "response_body"
            try:
                data = response.json()
                check_deadline()
                if isinstance(data, dict) and data.get("choices"):
                    return status_code, "", data
            except ValueError:
                pass
            except (requests.RequestException, TimeoutError):
                raise
            except Exception:
                pass
        normalized = {
            "choices": [{
                "message": {
                    "content": "".join(content_parts),
                    "reasoning_content": "".join(reasoning_parts),
                },
                "finish_reason": finish_reason,
            }],
            "usage": usage or {},
            "model": returned_model,
            "system_fingerprint": system_fingerprint,
        }
        return status_code, "", normalized
    except (requests.RequestException, TimeoutError) as exc:
        # Only fixed stage names, booleans and counts belong in normal metrics.
        # Never attach headers, URL, exception messages or the request payload.
        exc.vision_failure_context = {
            "failure_phase": failure_phase,
            "request_started": request_started,
            "response_headers_received": response is not None,
            "http_status": status_code,
            "partial_stream": is_sse,
            "stream_lines_received": stream_lines_received,
            "sse_events_received": sse_events_received,
            "stream_done_received": saw_done,
            "wall_deadline_exceeded": wall_deadline_exceeded,
            "incomplete_stream": incomplete_stream,
        }
        if is_sse:
            # This transient payload is consumed by VisionProvider. Only its
            # explicit capture=True audit path may persist raw_content.
            exc.vision_partial_result = {
                "http_status": status_code, "partial_stream": True,
                "content": "".join(content_parts),
                "reasoning_chars": sum(map(len, reasoning_parts)),
                "model": returned_model, "system_fingerprint": system_fingerprint,
                "usage": usage or {}, "finish_reason": finish_reason,
            }
        raise
    finally:
        close = getattr(response, "close", None)
        if callable(close):
            close()


def _extract_first_json_object(content):
    """Extract the first balanced JSON object without breaking on braces in strings."""
    if not isinstance(content, str):
        return None
    text = content.strip()
    fence = chr(96) * 3
    if text.startswith(fence):
        text = re.sub(r"^" + re.escape(fence) + r"(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*" + re.escape(fence) + r"$", "", text)
    for start, char in enumerate(text):
        if char != "{":
            continue
        depth, in_string, escaped = 0, False, False
        for end in range(start, len(text)):
            current = text[end]
            if in_string:
                if escaped:
                    escaped = False
                elif current == "\\":
                    escaped = True
                elif current == '"':
                    in_string = False
                continue
            if current == '"':
                in_string = True
            elif current == "{":
                depth += 1
            elif current == "}":
                depth -= 1
                if depth == 0:
                    try:
                        parsed = json.loads(text[start:end + 1])
                    except (TypeError, ValueError, json.JSONDecodeError):
                        break
                    if isinstance(parsed, dict):
                        return parsed
                    break
    return None


def _normalize_graph_data(raw_graphs):
    """Validate Qwen's per-graph edge table; never promote malformed edges to facts."""
    if not isinstance(raw_graphs, list):
        return None
    if not raw_graphs:
        return []
    normalized = []
    for graph_index, source in enumerate(raw_graphs[:12], 1):
        if not isinstance(source, dict):
            return None
        raw_vertices = source.get("vertices")
        raw_edges = source.get("edges", [])
        if not isinstance(raw_vertices, list) or not raw_vertices or len(raw_vertices) > 100:
            return None
        if not isinstance(raw_edges, list) or len(raw_edges) > 300:
            return None

        def graph_kind(value, kind):
            if isinstance(value, bool):
                return value
            text = str(value or "").strip().lower()
            true_values = {
                "directed": {"directed", "有向", "有向图", "true", "yes"},
                "weighted": {"weighted", "带权", "有权", "true", "yes"},
                "multigraph": {"multigraph", "multi", "多重图", "有重边", "true", "yes"},
            }
            false_values = {
                "directed": {"undirected", "无向", "无向图", "false", "no"},
                "weighted": {"unweighted", "无权", "不带权", "false", "no"},
                "multigraph": {"simple", "simple graph", "简单图", "无重边", "false", "no"},
            }
            if text in true_values[kind]:
                return True
            if text in false_values[kind]:
                return False
            return "unknown"

        directed = graph_kind(source.get("directed"), "directed")
        weighted = graph_kind(source.get("weighted"), "weighted")
        multigraph = graph_kind(source.get("multigraph"), "multigraph")
        graph_id = str(source.get("id") or f"G{graph_index}").strip()[:48] or f"G{graph_index}"

        vertices, vertex_ids = [], set()
        for vertex_index, raw_vertex in enumerate(raw_vertices, 1):
            if isinstance(raw_vertex, str):
                vertex_id = raw_vertex.strip()
                label = vertex_id
                x = y = None
            elif isinstance(raw_vertex, dict):
                vertex_id = str(raw_vertex.get("id") or raw_vertex.get("label") or "").strip()
                label_value = raw_vertex.get("label")
                label = str(label_value).strip() if label_value is not None and str(label_value).strip() else None
                def coord(value):
                    try:
                        number = float(value)
                    except (TypeError, ValueError, OverflowError):
                        return None
                    return round(number, 5) if math.isfinite(number) and 0 <= number <= 1 else None
                x, y = coord(raw_vertex.get("x")), coord(raw_vertex.get("y"))
            else:
                return None
            if not vertex_id or vertex_id in vertex_ids:
                return None
            vertex_ids.add(vertex_id)
            vertices.append({"id": vertex_id, "label": label, "x": x, "y": y})

        complete_value = source.get("complete", False)
        complete = complete_value is True or (
            isinstance(complete_value, str) and complete_value.strip().lower() in {"true", "yes"}
        )
        uncertainties = []
        for item in (source.get("uncertain_edges") or [])[:80] if isinstance(source.get("uncertain_edges", []), list) else []:
            if isinstance(item, dict):
                a = str(item.get("from") or "").strip()
                b = str(item.get("to") or "").strip()
                reason = str(item.get("reason") or "端点待核对").strip()
                uncertainties.append(f"{a}→{b}（{reason}）" if a and b else reason[:160])
            elif isinstance(item, str) and item.strip():
                uncertainties.append(item.strip()[:160])
            else:
                uncertainties.append("存在无法解析的待核对边")

        edges = []
        for raw_edge in raw_edges:
            if not isinstance(raw_edge, dict):
                complete = False
                uncertainties.append(f"无法解析的边记录：{str(raw_edge)[:80]}")
                continue
            a = str(raw_edge.get("from") or raw_edge.get("source") or "").strip()
            b = str(raw_edge.get("to") or raw_edge.get("target") or "").strip()
            if a not in vertex_ids or b not in vertex_ids:
                complete = False
                uncertainties.append(f"{a or '?'}→{b or '?'}（端点不在顶点表中）")
                continue
            label_value = raw_edge.get("edge_label", raw_edge.get("label"))
            edge_label = str(label_value).strip()[:48] if label_value is not None and str(label_value).strip() else None
            weight_value = raw_edge.get("weight")
            weight = None
            if isinstance(weight_value, (int, float)) and not isinstance(weight_value, bool) and math.isfinite(float(weight_value)):
                weight = int(weight_value) if float(weight_value).is_integer() else round(float(weight_value), 6)
            elif isinstance(weight_value, str) and re.fullmatch(r"\s*-?\d+(?:\.\d+)?\s*", weight_value):
                number = float(weight_value)
                weight = int(number) if number.is_integer() else round(number, 6)
            edges.append({"from": a, "to": b, "edge_label": edge_label, "weight": weight})

        pair_counts = {}
        for edge in edges:
            a, b = edge["from"], edge["to"]
            key = (a, b) if directed is True else tuple(sorted((a, b)))
            pair_counts[key] = pair_counts.get(key, 0) + 1
        if multigraph is not True:
            duplicates = [key for key, count in pair_counts.items() if count > 1]
            if duplicates:
                complete = False
                uncertainties.append("相同端点出现多条边记录，需确认是否为重边")
        if directed == "unknown":
            complete = False
            uncertainties.append("有向/无向属性待核对")
        if weighted is True and any(edge["weight"] is None for edge in edges):
            complete = False
            uncertainties.append("部分边权未确认")
        if weighted == "unknown":
            complete = False
            uncertainties.append("是否带权待核对")
        if multigraph == "unknown" and any(count > 1 for count in pair_counts.values()):
            complete = False
            uncertainties.append("重边情况待核对")
        if uncertainties:
            complete = False

        normalized.append({
            "id": graph_id,
            "directed": directed,
            "weighted": weighted,
            "multigraph": multigraph,
            "vertices": vertices,
            "edges": edges,
            "uncertain_edges": list(dict.fromkeys(uncertainties))[:80],
            "complete": bool(complete),
        })
    return normalized


def _format_graph_data(graphs):
    """Render validated graph data into a count-consistent visual description."""
    if not graphs:
        return ""
    if all(g.get('schema_version') == 'dmate.graph/1' for g in graphs):
        from graph_schema import describe_graphs
        return describe_graphs(graphs)
    lines, needs_review = [], False
    for graph_index, graph in enumerate(graphs, 1):
        graph_id = graph["id"]
        directed, weighted, multigraph = graph["directed"], graph["weighted"], graph["multigraph"]
        if directed is True:
            graph_type, connector = "有向图", "→"
        elif directed is False:
            graph_type, connector = "无向图", "-"
        else:
            graph_type, connector = "方向待核对的图", "—"
        weighted_text = "带权" if weighted is True else "无权" if weighted is False else "权值属性待核对"
        multi_text = "多重图" if multigraph is True else "简单图" if multigraph is False else "重边情况待核对"
        vertices = [vertex["id"] for vertex in graph["vertices"]]
        vertex_set = set(vertices)
        incident = {endpoint for edge in graph["edges"] for endpoint in (edge["from"], edge["to"])}
        isolated = [vertex for vertex in vertices if vertex not in incident]

        pair_counts, pair_seen = {}, {}
        for edge in graph["edges"]:
            a, b = edge["from"], edge["to"]
            key = (a, b) if directed is True else tuple(sorted((a, b)))
            pair_counts[key] = pair_counts.get(key, 0) + 1
        edge_texts = []
        for edge in graph["edges"]:
            a, b = edge["from"], edge["to"]
            label = f"{a}{connector}{b}"
            extras = []
            if a == b:
                extras.append("自环")
            if edge.get("edge_label"):
                extras.append(f"边名 {edge['edge_label']}")
            if edge.get("weight") is not None:
                extras.append(f"权值 {edge['weight']}")
            key = (a, b) if directed is True else tuple(sorted((a, b)))
            if pair_counts.get(key, 0) > 1:
                pair_seen[key] = pair_seen.get(key, 0) + 1
                extras.append(f"平行边 {pair_seen[key]}/{pair_counts[key]}")
            if extras:
                label += "（" + "，".join(extras) + "）"
            edge_texts.append(label)

        line = f"图{graph_index}（{graph_id}）：{graph_type}，{weighted_text}，{multi_text}。"
        line += "顶点：" + "、".join(vertices) + "。"
        if isolated:
            line += "孤立顶点：" + "、".join(isolated) + "。"
        if edge_texts:
            line += "边：" + "、".join(edge_texts) + "。"
        if graph["complete"] and not graph["uncertain_edges"]:
            line += f"共 {len(graph['edges'])} 条边。"
        else:
            line += f"当前已确认 {len(graph['edges'])} 条边；总边数待核对。"
            needs_review = True
        if graph["uncertain_edges"]:
            line += "待核对项：" + "；".join(graph["uncertain_edges"][:8]) + "。"
            needs_review = True
        if directed == "unknown" or weighted == "unknown" or multigraph == "unknown":
            needs_review = True
        lines.append(line)
    text = "\n".join(lines)
    return ("【图形结构待核对】\n" + text) if needs_review else text


def _extract_vision_json(content):
    """从视觉模型输出中稳健提取 JSON。"""
    if not isinstance(content, str):
        return None

    text = content.strip()
    if not text:
        return None

    data = _extract_first_json_object(text)
    if not isinstance(data, dict):
        return None

    corrected_text = data.get("corrected_text", "")
    visual_text = data.get("visual_text", "")
    graph_data = _normalize_graph_data(data.get("graph_data"))
    raw_has_visual = data.get("has_visual_structure", bool(visual_text) or bool(graph_data))
    image_kind = data.get("image_kind", "uncertain")
    if image_kind not in {"exercise", "non_exercise", "uncertain"}:
        image_kind = "uncertain"

    if isinstance(raw_has_visual, bool):
        has_visual = raw_has_visual
    elif isinstance(raw_has_visual, str):
        has_visual = raw_has_visual.strip().lower() in {
            "1", "true", "yes", "on"
        }
    else:
        has_visual = bool(raw_has_visual)

    if not isinstance(corrected_text, str) or not isinstance(visual_text, str):
        return None

    corrected_text = corrected_text.strip()
    visual_text = visual_text.strip()

    # Truncated question text is unsafe. If a valid edge table is present,
    # the system rebuilds graph prose from it instead of trusting a long
    # free-form description.
    if len(corrected_text) > 5000:
        return None
    if graph_data:
        canonical_visual = _format_graph_data(graph_data)
        if canonical_visual and len(canonical_visual) <= 6000:
            visual_text = canonical_visual
            has_visual = True
        elif len(visual_text) > 3000:
            return None
    elif len(visual_text) > 3000:
        return None
    if not corrected_text and not visual_text and image_kind != "non_exercise":
        return None
    uncertain_fields = data.get("uncertain_fields", [])
    if not isinstance(uncertain_fields, list):
        return None
    uncertain_fields = [x.strip()[:240] for x in uncertain_fields[:12]
                        if isinstance(x, str) and x.strip()]

    return {
        "corrected_text": corrected_text,
        "visual_text": visual_text if bool(has_visual) else "",
        "has_visual_structure": bool(has_visual and visual_text),
        "image_kind": image_kind,
        "uncertain_fields": uncertain_fields,
        "graph_data": graph_data,
    }


def _vision_success(corrected_text, visual_text, uncertain_fields=None, image_kind="uncertain", graph_data=None):
    return {
        "ok": True,
        # 保留 reply 字段，兼容已有 app.py / 旧代码。
        "reply": visual_text,
        "corrected_text": corrected_text,
        "visual_text": visual_text,
        "image_kind": image_kind,
        "uncertain_fields": uncertain_fields or [],
        "graph_data": graph_data or [],
    }


def _diagram_grid_crops(image, *, individual=False, with_boxes=False):
    """Find genuinely blank gutters between textbook graph panels.

    This supplies magnified *image evidence*, not a claimed topology. Require
    blank columns across the whole drawing; regular point layouts alone are
    not enough to assert that a figure contains several separate graphs.
    Six-tree sheets are commonly 3 columns x 2 rows; cutting at 60% height
    truncates incident edges and causes the model to invent closing strokes.
    """
    width, height = image.size
    if width < 240 or height < 180:
        return []
    scaled = image.convert("L")
    factor = min(1.0, 650.0 / max(width, height))
    if factor < 1:
        scaled = scaled.resize(
            (max(1, int(width * factor)), max(1, int(height * factor))),
            Image.Resampling.BILINEAR
        )
    w, h = scaled.size
    pixels = scaled.load()
    col_ink = [0] * w
    row_ink = [0] * h
    for y in range(h):
        for x in range(w):
            if pixels[x, y] < 205:
                col_ink[x] += 1
                row_ink[y] += 1

    def blank_gutters(counts, transverse, n, limit):
        threshold = max(1, int(transverse * .004))
        shortest = max(7, int(n * .027))
        runs = []
        begin = None
        for pos in range(n + 1):
            empty = pos < n and counts[pos] <= threshold
            if empty and begin is None:
                begin = pos
            elif not empty and begin is not None:
                if (pos - begin >= shortest
                        and begin >= int(n * .09)
                        and pos <= int(n * .91)):
                    runs.append((begin, pos))
                begin = None
        # Prefer actual broad panel gutters to tiny blank slots in lettering.
        return sorted(runs, key=lambda pair: pair[1]-pair[0], reverse=True)[:limit]

    x_gaps = blank_gutters(col_ink, h, w, 3)
    if not x_gaps:
        return []
    x_cuts = sorted(round((a+b)/2 * width/w) for a, b in x_gaps)
    columns = len(x_cuts) + 1
    # This detector only supplies crops for ordinary 2/3/4-column arrangements.
    if columns not in (2, 3, 4):
        return []
    y_gaps = blank_gutters(row_ink, w, h, 1)
    y_cuts = [round((a+b)/2 * height/h) for a, b in y_gaps]
    # Only use separate row crops when a substantial horizontal gutter
    # truly separates panels. Otherwise group complete columns.
    x_edges = [0, *x_cuts, width]
    y_edges = [0, *y_cuts, height]
    if individual and len(y_edges) == 3:
        boxes = [
            (x_edges[i], y_edges[j], x_edges[i+1], y_edges[j+1])
            for j in range(2) for i in range(columns)
        ]
    else:
        boxes = [
            (x_edges[i], 0, x_edges[i+1], height)
            for i in range(columns)
        ]
    # A small margin into the otherwise empty gutter never touches another
    # graph but avoids losing vertex circles exactly on a panel boundary.
    output = []
    for left, top, right, bottom in boxes:
        margin_x = min(12, max(3, int(width * .007)))
        margin_y = min(12, max(3, int(height * .007)))
        box = (max(0,left-margin_x), max(0,top-margin_y),
               min(width,right+margin_x), min(height,bottom+margin_y))
        if box[2]-box[0] >= 65 and box[3]-box[1] >= 65:
            output.append((image.crop(box), box) if with_boxes else image.crop(box))
    return output


def _prepare_vision_images(image_bytes, review_regions=None, graph_regions=None, *, graph_only_mode=False):
    """返回整图和局部放大 PNG；所有图片使用同一个 EXIF 方向。

    有 OCR 区域时优先放大题干；如果 review_regions 为 None，表示普通 OCR
    没拿到可用文字，此时按纯图模式同时补充上下、左右半幅，方便识别
    并排或上下排列的多个无标签图。
    """
    with Image.open(io.BytesIO(image_bytes)) as source:
        original = ImageOps.exif_transpose(source).convert("RGB")
    width, height = original.size
    if graph_only_mode:
        # Graph-only calls should spend image tokens on topology, not OCR title crops.
        review_regions = None

    def encode(image, max_side, enlarge=False):
        longest = max(image.size)
        scale = min(3.0 if enlarge else 1.0, max_side / longest)
        if scale != 1.0:
            image = image.resize(
                (max(1, round(image.width * scale)), max(1, round(image.height * scale))),
                Image.Resampling.LANCZOS,
            )
        output = io.BytesIO()
        image.save(output, format="PNG")
        encoded = base64.b64encode(output.getvalue()).decode("ascii")
        return "data:image/png;base64," + encoded

    def enhance_crop(image):
        # The original full image is always sent unchanged. Only a bounded
        # crop gets slight contrast + unsharp-mask to help read faint labels.
        # Unlike thresholding this does not erase thin graph lines.
        if min(image.size) < 40:
            return image
        enhanced = ImageEnhance.Contrast(image).enhance(1.12)
        return enhanced.filter(ImageFilter.UnsharpMask(radius=1.0, percent=95, threshold=2))

    pure_visual_mode = review_regions is None
    crops = []
    if graph_regions and len(graph_regions)>4:
        # Many textbook diagrams on two slides: use grouped row crops rather
        # than sending a paid vision model 8-12 tiny duplicated pictures.
        region_groups=[]
        for box in sorted(graph_regions,key=lambda r:(r[1]+r[3])/2):
            cy=(box[1]+box[3])/2
            if not region_groups or cy-(region_groups[-1][-1][1]+region_groups[-1][-1][3])/2>.14:
                region_groups.append([box])
            else:region_groups[-1].append(box)
        graph_regions=[(min(r[0] for r in group),min(r[1] for r in group),
                        max(r[2] for r in group),max(r[3] for r in group))
                       for group in region_groups[:3]]
    # Full-image graph localization feeds targeted crops BEFORE OCR title crops.
    # Expand outward to retain entire incident edges and vertex circles.
    for region in (graph_regions or [])[:4]:
        try:
            x1,y1,x2,y2 = [float(v) for v in region]
            if not (0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1):continue
            margin_x=max(.013,(x2-x1)*.1)
            margin_y=max(.015,(y2-y1)*.12)
            box=(max(0,int((x1-margin_x)*width)),max(0,int((y1-margin_y)*height)),
                 min(width,int((x2+margin_x)*width)),min(height,int((y2+margin_y)*height)))
            if box[2]-box[0]>25 and box[3]-box[1]>25:crops.append(original.crop(box))
        except (TypeError,ValueError,OverflowError):continue
    for region in (review_regions or [])[:2]:
        try:
            if len(region) != 4:
                continue
            values = [float(x) for x in region]
            if not all(math.isfinite(x) and 0 <= x <= 1 for x in values):
                continue
            x1, y1, x2, y2 = values
            if x2 <= x1 or y2 <= y1:
                continue
            box = (math.floor(x1 * width), math.floor(y1 * height),
                   math.ceil(x2 * width), math.ceil(y2 * height))
            crops.append(original.crop(box))
        except (TypeError, ValueError, OverflowError):
            continue
    # Prefer whitespace-demarcated columns over the old arbitrary top/bottom
    # cuts. A Stanford 3x2 tree slide must keep all six diagrams intact.
    panel_detected = False
    if len(graph_regions or []) < 4:
        panel_crops = _diagram_grid_crops(original)
        if len(panel_crops) >= 2:
            crops = panel_crops[:4]
            panel_detected = True
    # OCR may only find a tiny “(b)” caption and supply review regions around
    # the caption while missing the actual graph above it. Preserve structural
    # left/right crops for wide graph illustrations even when OCR found text.
    if (not panel_detected and crops
            and len(graph_regions or []) < 3 and width >= height * 1.28):
        crops.extend([
            original.crop((0, 0, math.ceil(width * 0.57), height)),
            original.crop((math.floor(width * 0.43), 0, width, height)),
        ])
    # Four diagrams in one landscape textbook row need four *separate*
    # magnified columns. OCR review regions often cover only the title,
    # while generic top/bottom crops shrink the edge crossings too much.
    # The full original is still always sent as the first image.
    if not panel_detected and width >= height * 2.1 and len(graph_regions or []) < 3:
        crops = [
            original.crop((
                max(0, round(width * (i / 4 - .018))), 0,
                min(width, round(width * ((i + 1) / 4 + .018))), height
            )) for i in range(4)
        ]
    if not crops:
        if pure_visual_mode and graph_only_mode:
            # Graph-only mode uses overlapping full-height columns for landscape
            # sheets and full-width rows for portrait sheets. This covers both
            # panels without spending image tokens on redundant quadrant crops.
            if width >= height:
                crops = [
                    original.crop((0, 0, math.ceil(width * 0.6), height)),
                    original.crop((math.floor(width * 0.4), 0, width, height)),
                ]
            else:
                crops = [
                    original.crop((0, 0, width, math.ceil(height * 0.6))),
                    original.crop((0, math.floor(height * 0.4), width, height)),
                ]
        elif pure_visual_mode:
            # Preserve the existing general-image path unchanged.
            crops = [
                original.crop((0, 0, width, math.ceil(height * 0.6))),
                original.crop((0, math.floor(height * 0.4), width, height)),
                original.crop((0, 0, math.ceil(width * 0.6), height)),
                original.crop((math.floor(width * 0.4), 0, width, height)),
            ]
        else:
            crops = [
                original.crop((0, 0, width, math.ceil(height * 0.6))),
                original.crop((0, math.floor(height * 0.4), width, height)),
            ]
    # Keep ordinary image analysis at three supplementary crops. Graph-only
    # requests may keep four when the detector found four distinct graph regions
    # or the source is a very wide multi-panel sheet; never silently omit panel 3
    # from the explicit four-column crop path above.
    max_crops = 4 if graph_only_mode and (
        len(graph_regions or []) >= 4 or width >= height * 2.1
    ) else 3
    if len(crops) > max_crops:
        if max_crops == 4:
            sample_indices = sorted({
                0,
                round((len(crops) - 1) / 3),
                round(2 * (len(crops) - 1) / 3),
                len(crops) - 1,
            })
        else:
            sample_indices = sorted({0, (len(crops) - 1) // 2, len(crops) - 1})
        crops = [crops[index] for index in sample_indices]
    return [encode(original, 2200)] + [encode(enhance_crop(crop), 1600, True) for crop in crops]


def _compact_opencv_graph_hints(graphs, max_chars=5000):
    """Keep valid, position-aware OpenCV evidence instead of slicing arbitrary JSON."""
    compact_graphs = []
    for graph in (graphs or [])[:12]:
        if not isinstance(graph, dict):
            continue
        vertices = []
        for vertex in (graph.get("vertices") or [])[:32]:
            if not isinstance(vertex, dict):
                continue
            try:
                vertices.append({
                    "id": str(vertex.get("id", "")),
                    "x": round(float(vertex["x"]), 4),
                    "y": round(float(vertex["y"]), 4),
                    "label": vertex.get("label"),
                })
            except (KeyError, TypeError, ValueError):
                continue
        edges = [
            [str(edge[0]), str(edge[1])]
            for edge in (graph.get("edges") or [])[:64]
            if isinstance(edge, (list, tuple)) and len(edge) == 2
        ]
        uncertain = [
            [str(edge[0]), str(edge[1])]
            for edge in (graph.get("uncertain_edges") or [])[:48]
            if isinstance(edge, (list, tuple)) and len(edge) == 2
        ]
        item = {
            "id": str(graph.get("id", "")),
            "vertex_count": int(graph.get("vertex_count", len(vertices)) or len(vertices)),
            "vertices": vertices,
            "edges": edges,
            "uncertain_edges": uncertain,
            "confidence": str(graph.get("confidence", "unknown")),
            "detector_agreement": str(graph.get("detector_agreement", "unknown")),
            "bbox": graph.get("bbox"),
        }
        candidate = compact_graphs + [item]
        payload = {"graphs": candidate, "omitted_graphs": max(0, len(graphs or []) - len(candidate))}
        if len(json.dumps(payload, ensure_ascii=False)) > max_chars:
            item["edges"] = edges[:24]
            item["uncertain_edges"] = uncertain[:16]
            payload = {
                "graphs": compact_graphs + [item],
                "omitted_graphs": max(0, len(graphs or []) - len(compact_graphs) - 1),
            }
            if len(json.dumps(payload, ensure_ascii=False)) > max_chars:
                break
        compact_graphs.append(item)
    return {"graphs": compact_graphs, "omitted_graphs": max(0, len(graphs or []) - len(compact_graphs))}


def analyze_image_structure(image_bytes, ocr_text="", retries=1, review_regions=None, opencv_graphs=None):
    """
    使用整图与局部放大图独立转录题干、解析图形结构。
    ocr_text 仅用于判断是否进入图论专用识别路径；图论任务不再要求视觉模型重复转录题干。非图论图片继续使用原通用提示词。

    这是 OCR 的增强层：
    - OCR 失败不依赖这里；
    - Vision 失败也不会让已经成功的 OCR 整体失败。
    """
    if not VISION_ENABLED:
        print("Qwen Vision 已跳过：VISION_ANALYSIS_ENABLED 当前关闭。")
        return _failure("图形理解功能当前已关闭。")

    if not API_KEY:
        print("Qwen Vision 已跳过：未设置 DASHSCOPE_API_KEY / DASHSCOPE_VISION_API_KEY。")
        return _failure("图形理解服务尚未完成配置。")

    if not isinstance(image_bytes, (bytes, bytearray)) or not image_bytes:
        return _failure("没有检测到有效图片内容。")

    mime = _guess_image_mime(image_bytes)
    if not mime:
        return _failure("该图片格式暂不支持图形理解，请使用 JPG、PNG、GIF 或 WebP。")

    graph_only_mode = _is_graph_vision_task(ocr_text, opencv_graphs)
    vision_prompt = GRAPH_TOPOLOGY_PROMPT if graph_only_mode else VISION_PROMPT

    try:
        image_urls = _prepare_vision_images(
            image_bytes,
            None if graph_only_mode else review_regions,
            graph_regions=(opencv_graphs or {}).get("regions", []),
            graph_only_mode=graph_only_mode,
        )
    except Exception as exc:
        print(f"Vision 图片预处理失败：{type(exc).__name__}")
        return _failure("图片局部放大失败，已保留文字识别结果。")
    content_parts = [{"type": "text", "text": vision_prompt}]
    verified = (opencv_graphs or {}).get("graphs", [])
    if verified:
        content_parts.append({"type":"text", "text":(
            "以下是 OpenCV 从图像像素提取的顶点位置与边候选，不是确定真值，也不是已经识别出的真实顶点标签；必须逐项对照原图核实。"
            "先用每个顶点的归一化 x/y 位置匹配原图的 a/b/c 等标签，再逐线确认边。"
            "交叉点无实心圆点时不得换线或添加顶点；不要为了满足树的 n-1 条边而补边。"
            "confidence=partial 或 uncertain_edges 不得作为确定结论；若原图与候选矛盾，以原图为准。\n"
            + json.dumps(_compact_opencv_graph_hints(verified), ensure_ascii=False)
        )})
    if graph_only_mode and (opencv_graphs or {}).get("line_path_evidence"):
        try:
            from graph_structure import compact_line_evidence
            path_hints = compact_line_evidence(opencv_graphs)
            if path_hints:
                content_parts.append({"type": "text", "text": (
                    "以下是 OpenCV 沿真实线迹追踪得到的候选边路径，不是确定边。"
                    "每条记录只有在原图可核实两个端点及线条连续性时才可以进入最终边集。"
                    "相同端点的不同 path_variant 和 possible_parallel_strokes 只是不同走线候选，不能直接充当重边数。"
                    "arrow_hint 表示疑似箭头，两翼形状及箭尖目标必须对照原图确认；"
                    "若箭头方向与边表不符，应标不确定，不得强行接受候选。"
                    "只有原图实际存在多条独立线迹才可认定平行边。"
                    "交叉处没有顶点时应直行，不得转弯换线；低质量候选应忽略。\n"
                    + json.dumps(path_hints, ensure_ascii=False)
                )})
        except (ImportError, TypeError, ValueError) as path_exc:
            print(f"图路径证据传递降级：{type(path_exc).__name__}")

    for index, data_url in enumerate(image_urls):
        content_parts.append({"type": "text", "text": "完整上传图片" if index == 0 else f"局部放大 {index}"})
        content_parts.append({"type": "image_url", "image_url": {"url": data_url, "detail": "high"}})

    # Independent color-circle evidence is a *candidate*, not graph topology.
    red_vertex_groups = []
    try:
        from graph_colored_vertices import red_circle_panel_counts
        red_vertex_groups = red_circle_panel_counts(image_bytes)
        if red_vertex_groups:
            evidence = [
                {"x_center": g["x_center"], "pixel_vertex_candidates": g["vertex_count"]}
                for g in red_vertex_groups
            ]
            content_parts.append({"type": "text", "text":
                "OpenCV 从原始像素独立检测的红色圆形顶点候选，按原图从左到右：" +
                json.dumps(evidence, ensure_ascii=False) +
                "。这些不是确认的边集或图形真值，可能混入其他圆点。"
                "请逐个核对原图顶点，尤其别把线段中段的圆形节点省略；"
                "如果图形顶点数与候选不一致，请重新逐点核对。"
            })
    except Exception as exc:
        # Pixel evidence is optional; unsupported decoders must never crash OCR.
        print(f"红色圆形顶点像素复核不可用：{type(exc).__name__}")

    headers = {
        "Authorization": f"Bearer {API_KEY}",
        "Content-Type": "application/json"
    }

    payload = {
        "model": VISION_MODEL,
        "messages": [
            {
                "role": "user",
                "content": content_parts
            }
        ],
        # Preserve the compatibility route's explicit non-thinking default.
        "enable_thinking": VISION_ENABLE_THINKING,
        "temperature": 0.1,
        "max_tokens": VISION_MAX_OUTPUT_TOKENS,
        "stream": True,
        "stream_options": {"include_usage": True}
    }
    if VISION_ENABLE_THINKING:
        payload["thinking_budget"] = VISION_THINKING_BUDGET

    total_attempts = max(1, retries + 1)

    for attempt in range(total_attempts):
        try:
            print(
                f"正在调用 Qwen Vision（第 {attempt + 1}/{total_attempts} 次）；"
                f"mode={'graph-only' if graph_only_mode else 'general'}；model={VISION_MODEL}；endpoint={API_URL}；"
                f"thinking={VISION_ENABLE_THINKING}；"
                f"images={len(image_urls)}；max_tokens={payload['max_tokens']}"
            )

            status_code, response_text, result = _request_qwen_completion(
                payload, headers, timeout=(10, 120)
            )

            if status_code in RETRYABLE_STATUS:
                if attempt < total_attempts - 1:
                    wait_seconds = (2 ** attempt) + random.uniform(0, 0.4)
                    print(
                        f"Qwen Vision 暂时不可用，HTTP {status_code}，"
                        f"{wait_seconds:.1f} 秒后重试"
                    )
                    time.sleep(wait_seconds)
                    continue

                return _failure(
                    "图形结构理解暂时不可用，已保留文字识别结果。"
                )

            if status_code < 200 or status_code >= 300:
                print(
                    f"Qwen Vision 请求失败：HTTP {status_code}；"
                    f"响应内容：{response_text[:500]}"
                )
                return _failure(
                    "图形结构理解暂时不可用，已保留文字识别结果。"
                )

            if not isinstance(result, dict):
                print("Qwen Vision 流式响应未能解析为有效结果")
                return _failure(
                    "图形结构理解暂时不可用，已保留文字识别结果。"
                )

            choices = result.get("choices")
            if not choices:
                print(f"Qwen Vision 返回缺少 choices：{result}")
                return _failure(
                    "图形结构理解暂时不可用，已保留文字识别结果。"
                )

            choice = choices[0] if isinstance(choices[0], dict) else {}
            message = choice.get("message", {})
            if not isinstance(message, dict):
                message = {}

            content = message.get("content")
            if not isinstance(content, str) or not content.strip():
                reasoning_content = message.get("reasoning_content")
                reasoning_len = (
                    len(reasoning_content)
                    if isinstance(reasoning_content, str)
                    else 0
                )
                finish_reason = choice.get("finish_reason")
                usage = result.get("usage")

                print(
                    "Qwen Vision 返回空内容："
                    f"finish_reason={finish_reason!r}；"
                    f"reasoning_len={reasoning_len}；"
                    f"usage={usage!r}"
                )

                # 实验模型偶发空内容时自动再试一次，
                # 不让一次空响应直接把图形理解判定为失败。
                if attempt < total_attempts - 1:
                    time.sleep((2 ** attempt) + random.uniform(0, 0.4))
                    continue

                return _failure(
                    "图形结构理解没有返回有效结果，已保留文字识别结果。"
                )

            # 输出用尽预算时，即便是可解析 JSON，也可能漏掉后面的小问。
            parsed = None if choice.get("finish_reason") == "length" else _extract_vision_json(content)

            if parsed is None:
                print(
                    "Qwen Vision 返回内容不是有效 JSON："
                    f"{content[:500]!r}"
                )

                # 结构化结果很关键。第一次格式异常时自动再试一次，
                # 避免把一坨 JSON/自然语言直接显示给学生。
                if attempt < total_attempts - 1:
                    # If a caller explicitly enables a retry, raise the budget only
                    # modestly; never jump from the normal budget straight to 16k.
                    if choice.get("finish_reason") == "length":
                        payload["max_tokens"] = min(
                            8000, max(int(payload.get("max_tokens", 6000)) + 1000, 6000)
                        )
                    time.sleep((2 ** attempt) + random.uniform(0, 0.4))
                    continue

                return _failure(
                    "图片内容整理暂时失败，已保留普通文字识别结果。"
                )

            corrected_text = parsed["corrected_text"]
            visual_text = parsed["visual_text"]

            # 校对文字为空时不强行覆盖 OCR；app.py 会自动回退原 OCR。
            print(
                "Qwen Vision 调用成功："
                f"corrected_text={len(corrected_text)} chars；"
                f"visual_text={len(visual_text)} chars；"
                f"usage={result.get('usage')!r}"
            )

            graph_data = parsed.get("graph_data")
            if red_vertex_groups and isinstance(graph_data, list) and len(graph_data) == len(red_vertex_groups):
                disagreement = False
                for pixels, graph in zip(red_vertex_groups, graph_data):
                    if not isinstance(graph, dict):
                        continue
                    observed = len(graph.get("vertices") or [])
                    candidate = int(pixels["vertex_count"])
                    if observed != candidate:
                        disagreement = True
                        graph["complete"] = False
                        graph.setdefault("uncertain_edges", []).append(
                            f"像素检出的彩色圆形顶点候选数 {candidate} 与图中已记录的 {observed} 个不一致，请核对原图"
                        )
                if disagreement:
                    visual_text = _format_graph_data(graph_data)
                    print("颜色圆形像素证据与视觉顶点数冲突，降级为待核对")
            return _vision_success(
                corrected_text,
                visual_text,
                parsed["uncertain_fields"],
                parsed["image_kind"],
                graph_data,
            )

        except requests.exceptions.Timeout as exc:
            print(f"Qwen Vision 请求超时：{repr(exc)}")
            if attempt < total_attempts - 1:
                time.sleep((2 ** attempt) + random.uniform(0, 0.4))
                continue
            return _failure(
                "图形结构理解响应较慢，已保留文字识别结果。"
            )

        except requests.exceptions.ConnectionError as exc:
            print(f"Qwen Vision 网络连接异常：{repr(exc)}")
            if attempt < total_attempts - 1:
                time.sleep((2 ** attempt) + random.uniform(0, 0.4))
                continue
            return _failure(
                "图形结构理解暂时无法连接，已保留文字识别结果。"
            )

        except requests.exceptions.RequestException as exc:
            print(f"Qwen Vision 请求异常：{repr(exc)}")
            return _failure(
                "图形结构理解请求失败，已保留文字识别结果。"
            )

        except Exception as exc:
            print(f"Qwen Vision 未知异常：{repr(exc)}")
            return _failure(
                "图形结构理解暂时出现异常，已保留文字识别结果。"
            )

    return _failure(
        "图形结构理解暂时不可用，已保留文字识别结果。"
    )



GRAPH_AUDIT_PROMPT = """你是图论原始图片的第二名独立逐边核验员。只看所附原图和放大图，
不得使用其他模型已经给出的边集，不要推理解题结果。只核验图片中两个有标签的无向图。
必须按顶点位置先辨认标签，再对每一条笔画像素沿线追踪到实际两个端点。

重点：
- 两条直线在空白处交叉但没有实心圆点时，继续沿原来的斜率追踪；
  交叉处有实心黑点才是独立顶点，原斜线应当拆成两条边。
- 一条外部弧线要分别追踪两端：弧线经过某个顶点附近不等于从该顶点出发。
- 不要把经过左上点旁边的弧线当成左上点→右上点，需看它到底连左下或右下。
- 不要把直线和外部弧线误算成重边；只有两条线确实有相同端点才是重边。
- 顶点标签可能是字母 a～h 或整数 1～8（日本会津大学原图就是两种标签的对应）；先建立圆点与真实标签的对应关系，不要按阅读顺序猜边，也不能把整数当作边权或顶点个数。
- 每一条顶点边的 JSON 标签必须保留原有字母或数字，不允许把数字标签擅自改成 v1、v2；两张图标签形式不同并不代表不能同构。
- 边数必须实际数线条得到，不得因为你猜想两图同构而修改边集。
- 若一条边的端点无法完全确认，complete 必须 false，不许猜测边名。
- 不要输出图同构或其他问题答案，也不允许依据两个图应当同构来补造边。
- 只包含题干/说明文字而没有两幅完整无向图时不造图，graphs 设为空数组。

严格输出 JSON 对象，且仅此对象：
{"graphs":[
 {"index":1,"directed":false,"vertices":["a","b"],"edges":[["a","b"]],"complete":true},
 {"index":2,"directed":false,"vertices":["v","w"],"edges":[["v","w"]],"complete":true}
]}
若无法识别完整边集，使用 complete:false 和仅确认的边；不能用近似边凑齐。
"""


DIRECTED_GRAPH_AUDIT_PROMPT = """你是独立的高校图论有向图图像逐箭头核验员。必须只看原始图片及局部放大图，不使用其他模型转录。
图片可能有图(1)、图(2)、图(3)等多张独立的有向图。请逐图辨认所有顶点标签、每一条有向边的准确起点和箭头尖端。
尤其：图与图之间空白处绝对不存在跨图连接；两条线交叉且没有实心顶点时不可虚构节点；箭头尖端决定边的方向。
不能根据“理应连通”补边；不要用连通性的结论倒推图。看不清任何关键箭头或端点时将该图 complete 设为 false。
只返回 JSON 且格式严格为：
{"graphs":[{"index":1,"directed":true,"vertices":["a","b"],"edges":[["a","b"]],"complete":true}]}
请按原图全部编号逐一列出；不要输出问题答案。"""

MULTI_LABELLED_GRAPH_EDGE_AUDIT_PROMPT = """你是图论教材中三至六幅并列无向图的独立逐边审查员。只看原图和局部放大，不读取第一次 OCR 的边集，不解答题目。
请先找到每个完整独立图 G1、G2、G3……，逐图数黑点，核对每个点对应的 a、b、c、d、e、f 等原始标签。
对每条线从起点沿连续像素追踪至终点：交叉处没有实心黑点必须直行，不得换线；例如 b-e 和 a-f 相交不能额外构造 b-f。
无向边 a-b 和 b-a 是同一条，简单图禁止重复列出。不要为了使图“像树”而增删边。
一张图的边数必须等于去重后的边列表长度，全部顶点必须明确。无法确认关键端点就设置 complete=false，不猜测。
按原图从左到右排序，一幅图一个对象。只返回 JSON：
{"graphs":[{"index":1,"directed":false,"vertices":["a","b","c","d","e","f"],"edges":[["a","c"],["b","c"]],"complete":true}]}
若不存在三至六幅各有可读标签的完整无向图，graphs 返回空数组；不要虚构边。"""


MULTI_GRAPH_VERTEX_AUDIT_PROMPT = """你是第二位独立逐点审图员，不得读取其他模型生成的结构或利用题目要求猜出答案。
你会看到包含多幅互相独立的图论图形的原图及放大图，例如 Stanford 六种无标号树。
请为每一幅图按从左到右、从上到下的排列（图1、图2……），认真数出实际画出的顶点实心或空心小圆点个数与连续边笔画数。
若有多个上下排列的图，先在整图里确定每幅图的边界，局部放大图仅用于核实该边界里的线段。顶点处的一条线必须沿线连续延伸到另一真实顶点才算一条边。六点树图常有开放的两端，不能凭视觉对称或轮廓把末端自动闭合成第六条边。
顶点文字、线段交叉点（无实心圆）、线段折点不算新增顶点。不得根据“题目写六顶点”就让每张图有六个点；必须数画面。
若图形局部被遮挡、圆点不清或边界被裁切，complete=false，不猜数值。
仅输出严格 JSON 结构，不解释题目，不给图论结论：
{"graphs":[{"index":1,"vertex_count":6,"edge_count":5,"complete":true}]}
每幅图一个条目，不漏图，不把同一局部放大再当一张新图。"""


SINGLE_LABELLED_GRAPH_AUDIT_PROMPT = """你是第二名独立的图论原图逐边审查员。只根据上传的完整原图与放大图，不读取任何其他模型已生成的顶点表或边表。
本次图片主要有且只有一张带 A、B、C 等字母标签的无向图。请先锁定原图所有圆点与对应标签，再逐条沿笔画连续追踪每一条边到两端。
特别注意斜线交叉点如果没有黑色圆点绝非新顶点；连续直线要按原本走向跟踪，不可在交点转向；靠近另外顶点但实际并未连接的线不能凭位置添加新边。
例如 A—B 的笔画不等于 A—C；只有从 A 点实际延伸到 C 点的线才可写 A—C，不能因几何上靠近 C 就补造边。
先独立确认所有原始顶点，再列出完整无向边集；任何顶点或边的端点不清楚请将 complete=false，禁止猜测，也禁止根据题目想要的直径或色数倒推出边。
严格只输出以下 JSON 对象，不要任何自然语言：
{"graphs":[{"index":1,"directed":false,"vertices":["A","B"],"edges":[["A","B"]],"complete":true}]}
如果图片没有恰好一张完整的带字母无向图，graphs设为空数组。"""

def verify_graph_image_independently(image_bytes, retries=0, directed=False, count_only=False, single=False, multi_edges=False, panel_count=4):
    """A second *independent* image-model read for complex graph topology.

    Used for graph-isomorphism diagrams and independently checked directed
    connectivity diagrams, where Vision can misread arrowheads or crossings.
    Failure is explicit and never interpreted as agreement.
    """
    if not VISION_ENABLED or not API_KEY:
        return {"ok": False, "error": "图形逐边复核不可用"}
    if _guess_image_mime(image_bytes) is None:
        return {"ok": False, "error": "不支持的图片格式"}
    try:
        with Image.open(io.BytesIO(image_bytes)) as original:
            image = ImageOps.exif_transpose(original).convert("RGB")
        width, height = image.size
        # Always retain the original entire picture, and send overlapping
        # close-ups of each *actual graph region*. Prior NJU three-arrow
        # figures were tiny in an almost-square 1048×1170 worksheet: neither
        # the old wide nor portrait branch added ANY enlargement. Aizu's
        # vertically stacked two graphs had the same near-square issue.
        crops = [image]
        # Count-only audits group vertically stacked panels by column, so a
        # six-figure 3x2 sheet needs at most three close-ups rather than six.
        grid_crops = _diagram_grid_crops(image, individual=multi_edges)
        if count_only and len(grid_crops) >= 2:
            crops.extend(grid_crops[:4])
        elif (multi_edges and len(grid_crops) == max(3, min(6, int(panel_count)))):
            # For 5-6 panels, use evenly distributed close-ups plus the full
            # image; the full image still contains every panel.
            if len(grid_crops) > 4:
                sample_indices = sorted({
                    round(i * (len(grid_crops) - 1) / 3) for i in range(4)
                })
                crops.extend(grid_crops[index] for index in sample_indices)
            else:
                crops.extend(grid_crops)
        elif multi_edges and width >= height * 1.85:
            # Split 3-6 figure rows at their real panel count; fixed quarters
            # can cut a three/six-figure drawing through the middle of an edge.
            count = max(3, min(6, int(panel_count)))
            for i in range(count):
                crops.append(image.crop((
                    max(0, round(width * (i / count - .018))), 0,
                    min(width, round(width * ((i + 1) / count + .018))), height
                )))
        elif directed and 0.65 <= width / height <= 1.40:
            # A university worksheet often has 3 numbered arrow figures in
            # one horizontal row amid heading and unrelated proof exercises.
            # Include the full central band AND overlapping thirds so every
            # arrowhead can be followed to its precise dot.
            top = round(height * .25)
            bottom = round(height * .78)
            crops.append(image.crop((0, top, width, bottom)))
            for left, right in ((0, .40), (.30, .70), (.60, 1)):
                crops.append(image.crop((
                    round(left * width), top, round(right * width), bottom
                )))
        elif width >= height * 1.3:
            crops.extend([
                image.crop((0, 0, math.ceil(width * .60), height)),
                image.crop((math.floor(width * .40), 0, width, height)),
            ])
        elif height >= width:
            # Include borderline portrait sources such as Aizu's 402x453
            # two-graph isomorphism sheet; previously 1.15 was too strict,
            # silently skipping BOTH magnified diagrams.
            crops.extend([
                image.crop((0, 0, width, math.ceil(height * .60))),
                image.crop((0, math.floor(height * .40), width, height)),
            ])
        else:
            crops.extend([
                image.crop((0, 0, math.ceil(width * .60), height)),
                image.crop((math.floor(width * .40), 0, width, height)),
            ])
        def encode(im, max_side):
            factor = min(2.4, max_side / max(im.size))
            if factor != 1:
                im = im.resize((round(im.width * factor), round(im.height * factor)),
                               Image.Resampling.LANCZOS)
            out = io.BytesIO()
            im.save(out, format="PNG")
            return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode("ascii")
        images = [encode(im, 1800) for im in crops]
    except Exception as exc:
        print("逐边核验图片准备失败：", type(exc).__name__)
        return {"ok": False, "error": "无法放大图形"}
    audit_prompt = (MULTI_LABELLED_GRAPH_EDGE_AUDIT_PROMPT if multi_edges else
                    MULTI_GRAPH_VERTEX_AUDIT_PROMPT if count_only else
                    SINGLE_LABELLED_GRAPH_AUDIT_PROMPT if single else
                    DIRECTED_GRAPH_AUDIT_PROMPT if directed else GRAPH_AUDIT_PROMPT)
    audit_mode = ("multi_edges" if multi_edges else "count_only" if count_only else
                  "single" if single else "directed" if directed else "undirected")
    content = [{"type":"text", "text":audit_prompt}]
    for number, url in enumerate(images):
        content.extend([
            {"type":"text","text":"完整图像" if number == 0 else f"放大图形区域 {number}"},
            {"type":"image_url","image_url":{"url":url,"detail":"high"}},
        ])
    payload = {
        "model": VISION_MODEL,
        "messages": [{"role":"user","content":content}],
        "enable_thinking": VISION_ENABLE_THINKING,
        "temperature": 0.1,
        "max_tokens": VISION_MAX_OUTPUT_TOKENS,
        "stream":True,
        "stream_options":{"include_usage":True},
    }
    if VISION_ENABLE_THINKING:
        payload["thinking_budget"] = VISION_THINKING_BUDGET
    headers={"Authorization":f"Bearer {API_KEY}", "Content-Type":"application/json"}
    for attempt in range(max(1, retries + 1)):
        try:
            print(
                f"Qwen Vision 独立复核请求：mode={audit_mode}；"
                f"images={len(images)}；max_tokens={payload['max_tokens']}"
            )
            status_code, response_text, result = _request_qwen_completion(
                payload, headers, timeout=(10, 120)
            )
            if status_code < 200 or status_code >= 300:
                if status_code in RETRYABLE_STATUS and attempt < retries:
                    time.sleep(1)
                    continue
                return {"ok":False,"error":f"图形复核服务 HTTP {status_code}"}
            if not isinstance(result, dict):
                return {"ok":False,"error":"图形复核响应无法解析"}
            choices=result.get("choices") or []
            message=choices[0].get("message") if choices else None
            text=message.get("content") if isinstance(message,dict) else None
            if not isinstance(text,str) or not text.strip():
                if attempt < retries:
                    continue
                return {"ok":False,"error":"图形复核未输出结构"}
            data=_extract_first_json_object(text)
            if not isinstance(data, dict):
                return {"ok":False,"error":"图形复核结果不是 JSON"}
            graphs=data.get("graphs")
            if not isinstance(graphs,list):
                return {"ok":False,"error":"图形复核未输出列表"}
            print(f"Qwen Vision 独立复核成功：usage={result.get('usage')!r}")
            return {"ok":True,"graphs":graphs}
        except (requests.exceptions.Timeout,requests.exceptions.ConnectionError) as exc:
            if attempt < retries:
                continue
            return {"ok":False,"error":f"图形复核网络异常：{type(exc).__name__}"}
        except Exception as exc:
            print("独立逐边复核异常：",repr(exc))
            return {"ok":False,"error":"图形复核失败"}
    return {"ok":False,"error":"图形复核失败"}
