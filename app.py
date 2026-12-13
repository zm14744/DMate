import os
import copy
import json
import re
import secrets
import threading
import time
import smtplib
import ssl
import hmac
import requests
import hashlib
import gzip
from functools import lru_cache
from io import BytesIO
from email.message import EmailMessage
from datetime import timedelta
from collections import defaultdict, deque, OrderedDict
import ipaddress

from flask import Flask, abort, jsonify, render_template, request, session, make_response, has_request_context, send_file
from ios_webclip import build_ios_webclip_profile
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import safe_join

from ai import ask_ai, analyze_image_structure, verify_graph_image_independently, _trim_messages
from chat_limits import (
    MAX_MESSAGE_CHARS,
    MAX_HISTORY_MESSAGES as MAX_MESSAGES_PER_REQUEST,
    MAX_CONFIRMED_MESSAGE_CHARS,
    MAX_REFERENCE_ANSWER_CHARS,
    message_char_limit,
)
from graph_integrity import review_graph_transcriptions, answer_graph_isomorphism, contains_two_labeled_undirected_diagrams, has_critical_edge_or_arrow_uncertainty, FLAG as GRAPH_UNCERTAIN_FLAG
from graph_answer_integrity import (detect_count_inconsistency, review_directed_graphs,
    protect_uncertain_graph_answer, review_multi_graph_counts,
    detect_named_graph_degree_inconsistency, is_scanned_graph_solution_request,
    single_undirected_named_edges, review_single_undirected_graph,
    parse_labeled_multi_panels, review_labeled_multi_panels,
    FIGURE_VERTEX_COUNT)
from graph_exact_solver import solve_certified_graph
from graph_pipeline_version import active_pipeline, active_pipeline_version, graph_nextgen_enabled
from graph_consistency import reconcile_vision_edges, summarize_tree_question
from math_answer_guard import audit_explicit_count_answer
from solution_integrity import verify_exact_question
from answer_context_guard import missing_previous_problem
from graph_ocr_cleanup import clean_graph_question_text, select_graph_question_text, ocr_is_label_dominated
from classification_semantic import (
    apply_catalog_answer, classify_catalog_questions, local_catalog_classification,
)
from exercise_intent import (EXERCISE_INTENT_RULES, classify_exercise_request,
                             is_generic_continuation, resolve_exercise_request)
from exercise_relation_check import verify_relation_closure_count
from teaching import (
    _extract_explicit_review_question,
    analyze_messages,
    analyze_question,
    enrich_question_graph,
    extract_current_request,
    normalize_user_request_text,
)


# -----------------------------
# OCR 故障隔离
# -----------------------------
OCR_AVAILABLE = False
OCR_IMPORT_ERROR = None

try:
    if graph_nextgen_enabled():
        from ocr_runtime import OCRError, load_models, recognize_image
    else:
        from ocr import OCRError, load_models, recognize_image
    OCR_AVAILABLE = True
except Exception as exc:
    OCR_IMPORT_ERROR = repr(exc)
    print(f"OCR 模块导入失败：{OCR_IMPORT_ERROR}")

    class OCRError(Exception):
        pass

    load_models = None
    recognize_image = None



# -----------------------------
# 账号数据库（可选；未配置时不影响游客模式）
# -----------------------------
PSYCOPG_AVAILABLE = False
PSYCOPG_IMPORT_ERROR = None

try:
    import psycopg
    from psycopg.conninfo import make_conninfo
    from psycopg.rows import dict_row
    from psycopg.types.json import Jsonb
    PSYCOPG_AVAILABLE = True
except Exception as exc:
    psycopg = None
    make_conninfo = None
    dict_row = None
    Jsonb = None
    PSYCOPG_IMPORT_ERROR = repr(exc)
    print(f"PostgreSQL 驱动不可用：{PSYCOPG_IMPORT_ERROR}")


def _env_bool(name, default=False):
    raw = os.environ.get(name)
    if raw is None:
        return bool(default)
    return str(raw).strip().lower() not in {
        "0", "false", "no", "off", "disable", "disabled"
    }


def _build_database_dsn():
    direct = (
        os.environ.get("DATABASE_URL")
        or os.environ.get("POSTGRES_CONNECTION_STRING")
        or os.environ.get("POSTGRES_URL")
        or ""
    ).strip()
    if direct:
        return direct

    host = (os.environ.get("PGHOST") or os.environ.get("POSTGRES_HOST") or "").strip()
    port = (os.environ.get("PGPORT") or os.environ.get("POSTGRES_PORT") or "5432").strip()
    dbname = (os.environ.get("PGDATABASE") or os.environ.get("POSTGRES_DATABASE") or "").strip()
    user = (os.environ.get("PGUSER") or os.environ.get("POSTGRES_USERNAME") or "").strip()
    password = os.environ.get("PGPASSWORD") or os.environ.get("POSTGRES_PASSWORD") or ""

    if host and dbname and user and password and make_conninfo:
        return make_conninfo(host=host, port=port, dbname=dbname, user=user, password=password)
    return ""


AUTH_DATABASE_DSN = _build_database_dsn()
AUTH_SECRET_KEY = (
    os.environ.get("AUTH_SECRET_KEY")
    or os.environ.get("SECRET_KEY")
    or ""
).strip()
AUTH_CONFIGURED = bool(
    PSYCOPG_AVAILABLE
    and AUTH_DATABASE_DSN
    and AUTH_SECRET_KEY
)

# 邮件发送：Brevo API 为主通道，原 QQ/SMTP 保留为自动备用通道。
BREVO_API_KEY = (os.environ.get("BREVO_API_KEY") or "").strip()
BREVO_SENDER_EMAIL = (
    os.environ.get("BREVO_SENDER_EMAIL")
    or os.environ.get("SMTP_FROM_EMAIL")
    or ""
).strip()
BREVO_SENDER_NAME = (
    os.environ.get("BREVO_SENDER_NAME")
    or os.environ.get("SMTP_FROM_NAME")
    or "DMate"
).strip()
BREVO_API_URL = "https://api.brevo.com/v3/smtp/email"
BREVO_CONFIGURED = bool(BREVO_API_KEY and BREVO_SENDER_EMAIL)

SMTP_HOST = (os.environ.get("SMTP_HOST") or "smtp.qq.com").strip()
try:
    SMTP_PORT = int((os.environ.get("SMTP_PORT") or "465").strip())
except (TypeError, ValueError):
    SMTP_PORT = 465
SMTP_USERNAME = (os.environ.get("SMTP_USERNAME") or "").strip()
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD") or ""
SMTP_FROM_EMAIL = (os.environ.get("SMTP_FROM_EMAIL") or SMTP_USERNAME).strip()
SMTP_FROM_NAME = (os.environ.get("SMTP_FROM_NAME") or "DMate").strip()
SMTP_USE_SSL = _env_bool("SMTP_USE_SSL", True)
SMTP_CONFIGURED = bool(
    SMTP_HOST and SMTP_PORT and SMTP_USERNAME and SMTP_PASSWORD and SMTP_FROM_EMAIL
)
EMAIL_DELIVERY_CONFIGURED = bool(BREVO_CONFIGURED or SMTP_CONFIGURED)

MAX_SYNC_JSON_BYTES = 12 * 1024 * 1024
AUTH_RATE_LIMIT_WINDOW = 60
AUTH_RATE_LIMIT_COUNT = 20
EMAIL_CODE_TTL_SECONDS = 10 * 60
EMAIL_CODE_RESEND_SECONDS = 60
EMAIL_CODE_MAX_ATTEMPTS = 6
EMAIL_CODE_MAX_PER_HOUR = 8
_auth_schema_lock = threading.Lock()
_auth_schema_ready = False
_auth_rate_lock = threading.Lock()
_auth_rate_history = defaultdict(deque)


app = Flask(__name__)

# Bind health and the response from the actual /ocr worker to one startup
# source snapshot, including the shared semantic schema and web renderer.
from runtime_source_identity import compute_runtime_source, configured_recognition_budget
from server_i18n import (normalize_language, localized, request_language,
                         localize_error_payload, difficulty_label, topic_label)
_RUNTIME_SOURCE, _ = compute_runtime_source(os.path.dirname(os.path.abspath(__file__)))


# The HTML varies by client and signed session. Only public static files
# share compressed bytes across requests.
_OFFLINE_CONTENT_PACKS = {
    '/static/offline-content/concepts.zh-CN.json',
    '/static/offline-content/questions.zh-CN.json',
    '/static/offline-content/translations.en.json',
    '/static/offline-content/knowledge_graph.json',
}

# Each group contains adjacent, self-contained classic scripts from the online
# page, in their original execution order. The offline shell uses individual files.
_ONLINE_SCRIPT_GROUPS = {
    'workspace': (
        'offline-interface-state.js', 'language-catalog.js', 'language-knowledge.js', 'language.js',
        'modal-text.js', 'knowledge-graph-labels.js', 'knowledge-graph-sheet.js', 'knowledge-graph-desktop.js',
        'question-knowledge-graph.js', 'exercise-intent.js',
        'graph-editor-model.js', 'graph-editor-format.js', 'graph-editor-overlay.js', 'graph-editor.js',
        'math-diagram.js', 'math-markdown.js', 'ai-answer-renderer.js', 'delete-confirm.js',
        'drawing-export.js', 'drawing-workspace.js', 'graph-scan-workspace.js', 'voice-input.js',
        'concept-notebook-model.js', 'notebook-sheet.js', 'concept-notebook.js', 'chat-composer.js',
        'learning-review-guidance.js',
        'learning-report.js', 'chat-stream.js', 'conversation-titles.js', 'chat-message-edit.js',
        'conversation-image-drafts.js', 'ocr-task-client.js', 'learning-panel.js',
    ),
    'controls': (
        'control-focus.js',
        'conversation-tabs.js', 'desktop-shell.js', 'ui-tooltip.js', 'search-controls.js',
        'textarea-autosize.js', 'scrollbars.js', 'mobile-select.js',
    ),
}


@lru_cache(maxsize=len(_ONLINE_SCRIPT_GROUPS))
def _online_script_representations(group, revision):
    parts = []
    last_modified = 0
    for filename in _ONLINE_SCRIPT_GROUPS[group]:
        with open(os.path.join(app.static_folder, filename), 'rb') as source:
            parts.append(source.read())
            last_modified = max(last_modified, os.fstat(source.fileno()).st_mtime)
    # End any trailing line comment and separate IIFEs even without a final semicolon.
    source = b'\n;\n'.join(parts)
    encoded = gzip.compress(source, compresslevel=5, mtime=0)
    return ((source, hashlib.sha256(source).hexdigest()),
            (encoded, hashlib.sha256(encoded).hexdigest()), last_modified)


@app.route('/static/online/<group>.js')
def online_script_group(group):
    if group not in _ONLINE_SCRIPT_GROUPS:
        abort(404)
    plain, encoded, modified = _online_script_representations(group, _RUNTIME_SOURCE.get('manifest_sha256'))
    use_gzip = ('Range' not in request.headers
                and request.accept_encodings.best_match(('gzip', 'identity')) == 'gzip')
    data, etag = encoded if use_gzip else plain
    response = send_file(BytesIO(data), download_name=group + '.js', etag=etag, last_modified=modified)
    if use_gzip:
        response.headers['Content-Encoding'] = 'gzip'
    return response


def _compressible_static_request():
    return request.endpoint == 'static' and (
        request.path.endswith(('.js', '.css')) or request.path in _OFFLINE_CONTENT_PACKS)


@lru_cache(maxsize=192)
def _compressed_static_asset(filename, modified_ns, size):
    with open(filename, 'rb') as source:
        encoded = gzip.compress(source.read(), compresslevel=5, mtime=0)
    return encoded, hashlib.sha256(encoded).hexdigest()


@app.before_request
def serve_compressed_static_asset():
    if (not _compressible_static_request()
            or request.method not in ('GET', 'HEAD') or 'Range' in request.headers
            or request.accept_encodings.best_match(('gzip', 'identity')) != 'gzip'):
        return None
    filename = safe_join(app.static_folder, request.view_args['filename'])
    if filename is None:
        return None
    try:
        stat = os.stat(filename)
        encoded, etag = _compressed_static_asset(filename, stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None
    response = send_file(BytesIO(encoded), download_name=os.path.basename(filename),
                         etag=etag, last_modified=stat.st_mtime)
    response.headers['Content-Encoding'] = 'gzip'
    return response


@app.after_request
def localize_application_errors(response):
    if (request.path not in _OFFLINE_CONTENT_PACKS and response.is_json
            and request_language(request) == "en"):
        payload = response.get_json(silent=True)
        translated = localize_error_payload(payload, "en")
        if translated is not payload:
            response.set_data(app.json.dumps(translated))
    return response


@app.after_request
def attach_runtime_source(response):
    if request.path in ('/health', '/ready', '/ocr') and _RUNTIME_SOURCE['status'] == 'ok':
        response.headers['X-DMate-Runtime-Sha256'] = _RUNTIME_SOURCE['manifest_sha256']
    return response


# The native Android/WebView and desktop/Tauri shells open the remote site.
# Revalidate application code; pinned upstream assets use immutable versions.
@app.after_request
def prepare_web_response(response):
    path = request.path
    if _compressible_static_request() or request.endpoint == 'online_script_group':
        response.vary.add('Accept-Encoding')
    elif (request.endpoint in ('home', 'offline_learning_workspace')
          and request.method in ('GET', 'HEAD') and response.status_code == 200):
        response.vary.add('Accept-Encoding')
        if request.accept_encodings.best_match(('gzip', 'identity')) == 'gzip':
            response.set_data(gzip.compress(response.get_data(), compresslevel=3, mtime=0))
            response.headers['Content-Encoding'] = 'gzip'
    if (response.status_code in (200, 206, 304) and re.match(
            r'^/static/vendor/(?:mathjax|marked|dompurify|html2canvas|jspdf|fflate)-[0-9]+\.[0-9]+\.[0-9]+/', path)):
        response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    elif (response.status_code in (200, 206, 304)
          and path.startswith('/static/') and path.endswith(('.js', '.css'))
          and _RUNTIME_SOURCE.get('status') == 'ok'
          and request.args.get('v') == _RUNTIME_SOURCE.get('manifest_sha256')):
        # HTML is revalidated and pins these URLs to the exact deployed source
        # revision. Cache that immutable version, never unversioned update JSON
        # or a version URL served by an older pod during a rolling deployment.
        response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    elif (path == '/service-worker.js' or path == '/web-version' or
        (path.startswith('/static/') and path.endswith(('.js', '.css', '.json')))):
        response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate'
        response.headers['Pragma'] = 'no-cache'
        response.headers['Expires'] = '0'
    return response

# 账号只使用服务器签名的 HttpOnly Cookie；前端 JS 不保存登录令牌。
app.config.update(
    SECRET_KEY=AUTH_SECRET_KEY or secrets.token_hex(32),
    SESSION_COOKIE_NAME="dm_tutor_session",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=_env_bool("SESSION_COOKIE_SECURE", True),
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
    # 普通浏览器关闭/重新打开后仍保持登录；用户持续使用时滚动续期。
    SESSION_REFRESH_EACH_REQUEST=True,
)


# -----------------------------
# 知识图谱数据
# -----------------------------
_BASE_DIR = os.path.dirname(
    os.path.abspath(__file__)
)
_KNOWLEDGE_GRAPH_PATH = os.path.join(
    _BASE_DIR,
    "knowledge_graph.json"
)


def _load_knowledge_graph():
    try:
        with open(
            _KNOWLEDGE_GRAPH_PATH,
            "r",
            encoding="utf-8"
        ) as file:
            data = json.load(file)

        if not isinstance(data, dict):
            raise ValueError("知识图谱文件格式不正确")

        data.setdefault("version", 1)
        data.setdefault("title", "离散数学知识图谱")
        data.setdefault("description", "")
        data.setdefault("nodes", [])

        if not isinstance(data["nodes"], list):
            data["nodes"] = []

        return data

    except Exception as exc:
        print(
            f"知识图谱加载失败：{repr(exc)}"
        )
        return {
            "version": 1,
            "title": "离散数学知识图谱",
            "description": "知识图谱暂时不可用",
            "nodes": []
        }


KNOWLEDGE_GRAPH_DATA = _load_knowledge_graph()


# -----------------------------
# 基础限制
# -----------------------------
from image_upload_limits import MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS

# 每张原图单独上传；文字选区 JSON 最多 2MB，另外预留 multipart 协议开销。
# 文件本身仍在各上传接口按 MAX_IMAGE_BYTES 独立核对。
app.config["MAX_CONTENT_LENGTH"] = (
    MAX_IMAGE_BYTES + 2_000_000 + 512 * 1024
)

RATE_LIMIT_WINDOW = 60
RATE_LIMIT_CHAT = 20
RATE_LIMIT_OCR = 10


# -----------------------------
# 运行状态
# -----------------------------
_ocr_ready = False
_ocr_status = (
    "未初始化"
    if OCR_AVAILABLE
    else "不可用"
)
_ocr_stages = {}
_ocr_health_lock = threading.Lock()


def _local_ocr_execution(result):
    """Separate a worker's execution outcome from recognized content quality.

    New workers can return useful partial data without raising. An empty pure
    graph with text status=ok is still a successful text execution; a warning
    string is never evidence that the formula worker, specifically, failed.
    """
    if not isinstance(result, dict):
        raise ValueError("invalid_local_ocr_result")
    stages = {}
    if "resource_metrics" in result:
        for metric in result.get("resource_metrics") or []:
            if not isinstance(metric, dict) or metric.get("stage") not in ("layout", "text", "formula"):
                continue
            status = metric.get("status")
            if not isinstance(status, str) or not re.fullmatch(r"[a-z_]{1,48}", status):
                status = "unknown"
            stage = {"status": status}
            for key in ("error_kind", "phase"):
                value = metric.get(key)
                if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_]{1,80}", value):
                    stage[key] = value
            stages[metric["stage"]] = stage
        stages.setdefault("text", {"status": "unknown"})
    else:
        # Legacy recognize_image raises on text failure. It has no per-worker
        # metrics; a normal return certifies execution, not complete content.
        stages["text"] = {"status": "ok", "evidence": "legacy_return"}
    return {"available": OCR_AVAILABLE, "stages": stages,
            "text_succeeded": stages["text"]["status"] == "ok"}


def _record_ocr_execution(execution, *, warning=False):
    global _ocr_ready, _ocr_status, _ocr_stages
    stages = execution.get("stages") or {}
    text_status = (stages.get("text") or {}).get("status", "unknown")
    with _ocr_health_lock:
        _ocr_stages = copy.deepcopy(stages)
        _ocr_ready = execution.get("text_succeeded") is True
        if not _ocr_ready:
            _ocr_status = ({"memory_limit": "文字识别资源受限",
                            "memory_admission_rejected": "文字识别资源受限",
                            "timeout": "文字识别超时", "unknown": "文字识别状态未确认"}
                           .get(text_status, "文字识别暂不可用"))
        elif (stages.get("layout") or {}).get("status", "ok") != "ok":
            _ocr_status = "文字识别已就绪（版面识别降级）"
        elif (stages.get("formula") or {}).get("status", "ok") not in ("ok", "disabled", "not_run"):
            _ocr_status = "已就绪（公式识别降级）"
        else:
            _ocr_status = "已就绪（识别结果需核对）" if warning else "已就绪"


def _with_local_ocr_execution(response, execution):
    """Propagate local failure without erasing an independently reviewed body."""
    response = dict(response)
    diagnostics = dict(response.get("diagnostics") or {})
    diagnostics["local_ocr"] = copy.deepcopy(execution)
    response["diagnostics"] = diagnostics
    if (execution.get("required") is False
            and execution.get("mode") in ("skipped_for_semantic_reader", "semantic_with_local_tools")):
        # The semantic reader owns both the text and graph verdict. An
        # intentionally absent Paddle hint is neither a success nor a failure.
        return response
    if execution.get("text_succeeded") is True:
        return response
    text_evidence = dict(diagnostics.get("text_evidence") or {})
    visual_replacement = (text_evidence.get("source") == "original_visual_transcription"
                          and text_evidence.get("complete") is True
                          and text_evidence.get("visual_body_complete") is True
                          and text_evidence.get("second_pass_reviewed") is True)
    if visual_replacement:
        return response
    text_evidence.update(complete=False, local_text_succeeded=False)
    diagnostics["text_evidence"] = text_evidence
    review = dict(response.get("review") or {})
    reasons = [value for value in (review.get("reasons") or []) if isinstance(value, str)]
    reason = "题干文字尚未核对完整。"
    review.update(required=True, reasons=list(dict.fromkeys(reasons+[reason])))
    response["review"] = review
    if response.get("recognition_status") != "failed":
        response["recognition_status"] = "partial"
    response["warning"] = " ".join(review["reasons"])
    return response


def _graph_route_failure(kind, local_result, execution):
    """An entered new pipeline owns this request, including all its failures."""
    return _with_local_ocr_execution({
        "error": "本次图形结构识别未完成，请核对原图。",
        "recognition_status": "failed",
        "graph_display_version": active_pipeline_version(),
        "review": {"required": True, "reasons": ["图形识别未完成。"]},
        "diagnostics": {"stages": ["graph_route_failed"], "failure_kind": kind,
                        "legacy_vision_started": False,
                        "resource_metrics": local_result.get("resource_metrics", [])},
    }, execution)


def _semantic_ocr_selected():
    return (graph_nextgen_enabled()
            and active_pipeline() == "agent-tools")


def _semantic_local_result():
    """The graph pipeline runs bounded layout, text and geometry tools."""
    stages = {name: {"status": "skipped", "reason": "semantic_visual_reader",
                     "worker_started": False}
              for name in ("layout", "text", "formula")}
    stages["layout"] = {"status": "pending", "reason": "semantic_layout_tool", "worker_started": False}
    stages["text"] = {"status": "pending", "reason": "semantic_text_tool", "worker_started": False}
    result = {"text": "", "text_count": 0, "formula_count": 0,
              "warning": None, "review_regions": None,
              "layout": {"status": "pending", "regions": [],
                         "reason": "semantic_layout_tool"},
              "resource_metrics": [{"stage": name, **copy.deepcopy(status)}
                                   for name, status in stages.items()]}
    execution = {"available": OCR_AVAILABLE, "required": False,
                 "mode": "semantic_with_local_tools", "text_succeeded": False,
                 "stages": stages}
    return result, execution


def _semantic_tool_execution(response, execution):
    """Expose actual worker outcomes, not success inferred from a model answer."""
    updated = copy.deepcopy(execution)
    diagnostics = response.get("diagnostics") or {}
    workflow = diagnostics.get("semantic_workflow") or {}
    local_tools = workflow.get("local_tools") or diagnostics.get("local_tools") or {}
    for stage in ("layout", "text"):
        stage_tools = local_tools.get(stage) or {}
        metrics = stage_tools.get("resource_metrics") or []
        measurements = [row for row in metrics if isinstance(row, dict) and row.get("stage") == stage]
        if measurements:
            last = measurements[-1]
            updated["stages"][stage] = {key: copy.deepcopy(last[key]) for key in
                ("status", "worker_started", "model_inference_completed", "previous_model_result_reused",
                 "error_kind", "phase", "seconds") if key in last}
            updated["stages"][stage].setdefault("worker_started", False)
        else:
            updated["stages"][stage] = {"status": "not_reported", "worker_started": False}
    text_stage = updated["stages"]["text"]
    updated["text_succeeded"] = bool(text_stage.get("model_inference_completed")
                                      or text_stage.get("previous_model_result_reused"))
    updated["local_tools"] = {key: {"diagnostics": copy.deepcopy(value.get("diagnostics", []))}
        for key, value in local_tools.items() if isinstance(value, dict)}
    return updated


def _record_semantic_execution(execution, status):
    """Keep local-worker readiness distinct from the selected remote route."""
    global _ocr_ready, _ocr_status, _ocr_stages
    with _ocr_health_lock:
        _ocr_ready = execution.get("text_succeeded") is True
        _ocr_status = ("版面、Small文字与几何工具辅助视觉识别" if _ocr_ready
                       else "版面与几何工具辅助视觉识别，本轮Small文字候选未就绪")
        _ocr_stages = copy.deepcopy(execution.get("stages") or {})
        _ocr_stages["semantic"] = {"status": status, "pipeline": "agent-tools"}


def _run_graph_ocr_route(raw, result, local_execution, request_id, deadline, *, pipeline,
                         started_at=None):
    """One selected graph route owns its failures and remote budget."""
    from graph_confirmation import confirmation_owner
    from graph_upload_tasks import UPLOAD_TASKS, UploadAdmissionError
    owner = confirmation_owner()
    started_at = time.monotonic() if started_at is None else started_at
    semantic = local_execution.get("mode") in ("skipped_for_semantic_reader", "semantic_with_local_tools")
    try:
        from ocr_nextgen import recognize_graph_document
        with UPLOAD_TASKS.admit(owner, request_id):
            nextgen = recognize_graph_document(raw, result, graph_pipeline=pipeline,
                        task_id=request_id or None, request_deadline=deadline,
                        cancelled=(lambda: _ocr_is_cancelled(request_id, owner=owner)))
        if (not isinstance(nextgen, dict)
                or nextgen.get("recognition_status") not in ("complete", "partial", "failed", "not_graph")):
            raise ValueError("invalid_graph_pipeline_result")
        if semantic:
            local_execution = _semantic_tool_execution(nextgen, local_execution)
        if request_id and _take_ocr_cancelled(request_id):
            if semantic:
                _record_semantic_execution(local_execution, "cancelled")
            return jsonify({"cancelled": True})
        if semantic:
            _record_semantic_execution(local_execution, nextgen["recognition_status"])
        nextgen = dict(nextgen)
        nextgen.update(request_id=request_id, source_sha256=hashlib.sha256(raw).hexdigest(),
                       server_elapsed_seconds=round(time.monotonic()-started_at, 3))
        return jsonify(_with_local_ocr_execution(nextgen, local_execution))
    except UploadAdmissionError as exc:
        return jsonify({"error": ("此图片正在识别，请等待当前任务。" if exc.code == 'duplicate_active_task'
                                  else "当前识别任务较多，请稍后重试。"),
                        "error_code": exc.code, "request_id": request_id,
                        "source_sha256": hashlib.sha256(raw).hexdigest(),
                        "recognition_status": "failed"}), (409 if exc.code == 'duplicate_active_task' else 429)
    except Exception as nextgen_exc:
        print(f"分阶段图识别未完成：{type(nextgen_exc).__name__}")
        if request_id and _take_ocr_cancelled(request_id):
            if semantic:
                _record_semantic_execution(local_execution, "cancelled")
            return jsonify({"cancelled": True})
        if semantic:
            _record_semantic_execution(local_execution, "failed")
        failure = _graph_route_failure(type(nextgen_exc).__name__, result, local_execution)
        failure.update(request_id=request_id, source_sha256=hashlib.sha256(raw).hexdigest(),
                       server_elapsed_seconds=round(time.monotonic()-started_at, 3))
        return jsonify(failure), 503

_rate_lock = threading.Lock()
_request_history = defaultdict(deque)

# 图片识别撤销状态。当前部署使用单 worker + 多线程，进程内集合即可让
# “撤销”请求在普通 OCR 与 Vision 两阶段之间生效。
_ocr_cancel_lock = threading.Lock()
# Unmatched cancellation messages must not accumulate indefinitely.
# Keep cancellation longer than the complete multi-role upload deadline.
OCR_CANCEL_TTL_SECONDS = 360.0
OCR_CANCEL_MAX_PENDING = 1024
_cancelled_ocr_requests = OrderedDict()  # request ID -> monotonic expiration

# Only trust forwarding headers when the directly-connected proxy is explicitly
# configured. An arbitrary public client must never choose its own rate-limit IP.
TRUSTED_PROXY_CIDRS = []
for _cidr in (os.environ.get("TRUSTED_PROXY_CIDRS") or "").split(","):
    if _cidr.strip():
        try:
            TRUSTED_PROXY_CIDRS.append(ipaddress.ip_network(_cidr.strip(), strict=False))
        except ValueError:
            print("忽略无效的 TRUSTED_PROXY_CIDRS 项。")

RATE_LIMIT_MAX_IDENTITIES = 4096


def _normalize_ocr_request_id(value):
    request_id = str(value or "").strip()
    if not request_id or len(request_id) > 128:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9._:-]+", request_id):
        return ""
    return request_id


def _trim_ocr_cancellations(now):
    # OrderedDict preserves insertion order. Old IDs expire even when OCR
    # cancellation notices arrive without a matching upload.
    for key, expiry in list(_cancelled_ocr_requests.items()):
        if expiry <= now:
            _cancelled_ocr_requests.pop(key, None)
    while len(_cancelled_ocr_requests) > OCR_CANCEL_MAX_PENDING:
        _cancelled_ocr_requests.popitem(last=False)


def _ocr_cancel_key(request_id, owner=None):
    if owner is None and has_request_context():
        from graph_confirmation import confirmation_owner
        owner = confirmation_owner()
    return (owner, request_id) if owner is not None else request_id


def _mark_ocr_cancelled(request_id, *, owner=None):
    request_id = _normalize_ocr_request_id(request_id)
    if not request_id:
        return False
    request_id = _ocr_cancel_key(request_id, owner)
    with _ocr_cancel_lock:
        now = time.monotonic()
        _trim_ocr_cancellations(now)
        _cancelled_ocr_requests.pop(request_id, None)
        _cancelled_ocr_requests[request_id] = now + OCR_CANCEL_TTL_SECONDS
        _trim_ocr_cancellations(now)
    return True


def _take_ocr_cancelled(request_id, *, owner=None):
    """Keep cancellation sticky until TTL expiry for every in-flight retry.

    A duplicate request must not consume the cancellation while the original
    worker is still running. New attempts receive a new request/operation ID.
    """
    request_id = _normalize_ocr_request_id(request_id)
    if not request_id:
        return False
    request_id = _ocr_cancel_key(request_id, owner)
    with _ocr_cancel_lock:
        now = time.monotonic()
        _trim_ocr_cancellations(now)
        return request_id in _cancelled_ocr_requests


def _ocr_is_cancelled(request_id, *, owner=None):
    """Non-consuming cancellation check for model/tool stages in this upload."""
    request_id = _normalize_ocr_request_id(request_id)
    if not request_id:
        return False
    request_id = _ocr_cancel_key(request_id, owner)
    with _ocr_cancel_lock:
        _trim_ocr_cancellations(time.monotonic())
        return request_id in _cancelled_ocr_requests


def _get_client_ip():
    remote = (request.remote_addr or "").strip()
    try:
        peer = ipaddress.ip_address(remote)
    except ValueError:
        return "unknown"
    if not any(peer in network for network in TRUSTED_PROXY_CIDRS):
        return str(peer)

    # Walk backwards over the trusted proxy chain. Never take the leftmost
    # X-Forwarded-For value blindly: the client could have supplied it.
    chain = (request.headers.get("X-Forwarded-For") or "").split(",")
    for candidate in reversed(chain):
        try:
            address = ipaddress.ip_address(candidate.strip())
        except ValueError:
            return str(peer)
        if not any(address in network for network in TRUSTED_PROXY_CIDRS):
            return str(address)
    return str(peer)


def _trim_rate_limit_identities(history_map, now, window):
    # Bound the per-process rate-limit bookkeeping even under hostile traffic.
    if len(history_map) <= RATE_LIMIT_MAX_IDENTITIES:
        return
    for key, history in list(history_map.items()):
        if not history or now - history[-1] > window:
            history_map.pop(key, None)
    while len(history_map) > RATE_LIMIT_MAX_IDENTITIES:
        history_map.pop(next(iter(history_map)))


def _check_rate_limit(ip, route_name):
    """
    简单内存限流：
    - /chat 每分钟最多 20 次
    - /ocr  每分钟最多 10 次
    """
    limit = (
        RATE_LIMIT_CHAT if route_name == "chat" else
        45 if route_name == "ocr_cancel" else
        240 if route_name == "ocr_status" else
        120 if route_name == "graph_source" else
        30 if route_name == "figure_type" else RATE_LIMIT_OCR
    )

    # A signed logged-in session gets its own quota. Without this, users
    # behind the same hosted reverse proxy can exhaust each other's allowance.
    account_id = session.get("user_id")
    identity = f"user:{account_id}" if account_id else f"ip:{ip}"
    key = f"{route_name}:{identity}"
    now = time.time()

    with _rate_lock:
        history = _request_history[key]

        while (
            history
            and now - history[0] > RATE_LIMIT_WINDOW
        ):
            history.popleft()

        if len(history) >= limit:
            return False

        history.append(now)
        _trim_rate_limit_identities(_request_history, now, RATE_LIMIT_WINDOW)
        return True


def _warm_ocr_models():
    """
    后台预热 OCR。

    普通文字模型成功即可视为 OCR 可用；
    公式模型失败时由 ocr.py 自动降级。
    """
    global _ocr_ready
    global _ocr_status

    if not OCR_AVAILABLE:
        _ocr_ready = False
        _ocr_status = "不可用"
        return

    try:
        _ocr_status = "加载中"
        model_status = load_models()

        _ocr_ready = bool(
            model_status.get("text_ready")
        )

        if not _ocr_ready:
            _ocr_status = "文字识别未就绪"
        elif model_status.get("formula_ready"):
            _ocr_status = "已就绪"
        else:
            _ocr_status = "已就绪（公式识别降级）"

        print(f"OCR 模型预热完成：{_ocr_status}")

    except Exception as exc:
        _ocr_ready = False
        _ocr_status = "加载失败"
        print(
            f"OCR 模型预热失败：{repr(exc)}"
        )


if OCR_AVAILABLE and not graph_nextgen_enabled():
    threading.Thread(
        target=_warm_ocr_models,
        daemon=True
    ).start()


@app.errorhandler(413)
def request_too_large(_error):
    return jsonify({
        "error": "图片过大，请上传不超过 20MB 的图片"
    }), 413




# -----------------------------
# 账号 / 云同步
# -----------------------------
def _auth_rate_allowed(route_name):
    ip = _get_client_ip()
    key = f"auth:{route_name}:{ip}"
    now = time.time()

    with _auth_rate_lock:
        history = _auth_rate_history[key]
        while history and now - history[0] > AUTH_RATE_LIMIT_WINDOW:
            history.popleft()
        if len(history) >= AUTH_RATE_LIMIT_COUNT:
            return False
        history.append(now)
        _trim_rate_limit_identities(_auth_rate_history, now, AUTH_RATE_LIMIT_WINDOW)
        return True


class AuthBackendUnavailable(RuntimeError):
    """Authentication is temporarily unverifiable, not a revoked login."""


@app.errorhandler(AuthBackendUnavailable)
def _auth_backend_unavailable_response(_error=None):
    response = jsonify({
        "ok": False,
        "configured": True,
        "emailConfigured": EMAIL_DELIVERY_CONFIGURED,
        "errorCode": "auth_temporarily_unavailable",
        "retryable": True,
        "error": "账号服务暂时不可用，请稍后重试；登录状态和本机记录已保留",
    })
    response.status_code = 503
    response.headers["Cache-Control"] = "no-store"
    response.headers["Retry-After"] = "5"
    return response


def _auth_unavailable_response():
    if AUTH_CONFIGURED:
        return _auth_backend_unavailable_response()
    message = "账号系统尚未配置。请先连接 PostgreSQL，并设置 AUTH_SECRET_KEY"
    if not PSYCOPG_AVAILABLE:
        message = "账号系统缺少 PostgreSQL 驱动，请更新 requirements.txt 后重新部署"
    return jsonify({
        "ok": False,
        "configured": False,
        "error": message,
    }), 503


def _auth_connect():
    if not AUTH_CONFIGURED:
        raise RuntimeError("auth database is not configured")
    return psycopg.connect(
        AUTH_DATABASE_DSN,
        connect_timeout=6,
        row_factory=dict_row,
    )


def _ensure_auth_schema():
    global _auth_schema_ready
    if _auth_schema_ready:
        return True
    if not AUTH_CONFIGURED:
        return False

    with _auth_schema_lock:
        if _auth_schema_ready:
            return True
        try:
            with _auth_connect() as conn:
                with conn.cursor() as cur:
                    cur.execute("""
                        CREATE TABLE IF NOT EXISTS dm_users (
                            id BIGSERIAL PRIMARY KEY,
                            username VARCHAR(32) NOT NULL,
                            username_key VARCHAR(64) NOT NULL UNIQUE,
                            email VARCHAR(254),
                            email_key VARCHAR(254),
                            email_verified_at TIMESTAMPTZ,
                            password_hash TEXT NOT NULL,
                            recovery_code_hash TEXT,
                            recovery_code_created_at TIMESTAMPTZ,
                            auth_version BIGINT NOT NULL DEFAULT 1,
                            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                        )
                    """)
                    # 兼容已经存在的账号表：部署后自动补列，不需要手工迁移数据库。
                    cur.execute("ALTER TABLE dm_users ADD COLUMN IF NOT EXISTS email VARCHAR(254)")
                    cur.execute("ALTER TABLE dm_users ADD COLUMN IF NOT EXISTS email_key VARCHAR(254)")
                    cur.execute("ALTER TABLE dm_users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ")
                    cur.execute("ALTER TABLE dm_users ADD COLUMN IF NOT EXISTS recovery_code_hash TEXT")
                    cur.execute("ALTER TABLE dm_users ADD COLUMN IF NOT EXISTS recovery_code_created_at TIMESTAMPTZ")
                    cur.execute("ALTER TABLE dm_users ADD COLUMN IF NOT EXISTS auth_version BIGINT NOT NULL DEFAULT 1")
                    cur.execute("""
                        CREATE UNIQUE INDEX IF NOT EXISTS dm_users_email_key_unique
                        ON dm_users(email_key)
                        WHERE email_key IS NOT NULL
                    """)
                    cur.execute("""
                        CREATE TABLE IF NOT EXISTS dm_user_data (
                            user_id BIGINT PRIMARY KEY
                                REFERENCES dm_users(id) ON DELETE CASCADE,
                            data JSONB NOT NULL DEFAULT '{}'::jsonb,
                            revision BIGINT NOT NULL DEFAULT 0,
                            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                        )
                    """)
                    cur.execute("""
                        CREATE TABLE IF NOT EXISTS dm_email_codes (
                            id BIGSERIAL PRIMARY KEY,
                            purpose VARCHAR(16) NOT NULL,
                            email VARCHAR(254) NOT NULL,
                            email_key VARCHAR(254) NOT NULL,
                            username_key VARCHAR(64),
                            user_id BIGINT REFERENCES dm_users(id) ON DELETE CASCADE,
                            code_digest VARCHAR(64) NOT NULL,
                            attempts INTEGER NOT NULL DEFAULT 0,
                            expires_at TIMESTAMPTZ NOT NULL,
                            consumed_at TIMESTAMPTZ,
                            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                        )
                    """)
                    cur.execute("""
                        CREATE INDEX IF NOT EXISTS dm_email_codes_lookup_idx
                        ON dm_email_codes(purpose, email_key, created_at DESC)
                    """)
                    cur.execute("""
                        CREATE INDEX IF NOT EXISTS dm_email_codes_user_idx
                        ON dm_email_codes(user_id, created_at DESC)
                    """)
            _auth_schema_ready = True
            return True
        except Exception as exc:
            print(f"账号数据库初始化失败：{repr(exc)}")
            return False


RECOVERY_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,189}\.[^@\s]{2,63}$")


def _new_recovery_code():
    # 注册时自动赠送一枚高熵恢复码；明文只返回这一次。
    raw = "".join(secrets.choice(RECOVERY_CODE_ALPHABET) for _ in range(16))
    return "DM-" + "-".join(raw[index:index + 4] for index in range(0, 16, 4))


def _normalize_recovery_secret(value):
    # 新版允许用户登录后自行设置恢复码；只去掉首尾空白。
    return str(value or "").strip()


def _legacy_normalize_recovery_code(value):
    # 兼容旧版：旧恢复码写库前会去掉分隔符并转成大写。
    return re.sub(r"[^A-Za-z0-9]", "", str(value or "")).upper()


def _valid_custom_recovery_code(value):
    secret = _normalize_recovery_secret(value)
    if len(secret) < 8 or len(secret) > 64:
        return False
    return not any(ord(ch) < 32 or ord(ch) == 127 for ch in secret)


def _recovery_code_matches(stored_hash, supplied):
    if not stored_hash:
        return False
    current = _normalize_recovery_secret(supplied)
    if not current:
        return False
    try:
        if check_password_hash(stored_hash, current):
            return True
        legacy = _legacy_normalize_recovery_code(supplied)
        return bool(legacy and legacy != current and check_password_hash(stored_hash, legacy))
    except Exception:
        return False


def _normalize_username(value):
    username = str(value or "").strip()
    if not re.fullmatch(r"[\w.\-\u4e00-\u9fff]{2,32}", username, flags=re.UNICODE):
        return None, None, "用户名需为 2–32 个字符，只使用文字、数字、下划线、点或短横线"
    username_key = username.casefold()
    if len(username_key) > 64:
        return None, None, "用户名转换后的长度过长，请缩短用户名"
    return username, username_key, None


def _normalize_email(value):
    email = str(value or "").strip()
    email_key = email.casefold()
    if len(email) > 254 or len(email_key) > 254 or not EMAIL_RE.fullmatch(email):
        return None, None, "请输入正确的邮箱地址"
    return email, email_key, None


def _normalize_auth_credentials(payload):
    payload = payload if isinstance(payload, dict) else {}
    username, username_key, error = _normalize_username(payload.get("username"))
    if error:
        return None, None, error
    password = str(payload.get("password") or "")
    if len(password) < 8 or len(password) > 128:
        return None, None, "密码不能少于 8 位" if len(password) < 8 else "密码不能超过 128 位"
    return username, username_key, None


def _normalize_login_credentials(payload):
    payload = payload if isinstance(payload, dict) else {}
    identifier = str(payload.get("identifier") or payload.get("username") or "").strip()
    password = str(payload.get("password") or "")
    if not identifier:
        return None, None, None, "请输入用户名或邮箱"
    if len(password) < 6 or len(password) > 128:
        return None, None, None, "密码长度需为 6–128 个字符"

    if "@" in identifier:
        email, email_key, error = _normalize_email(identifier)
        if error:
            return None, None, None, "请输入正确的用户名或邮箱"
        return "email", email, email_key, None

    username, username_key, error = _normalize_username(identifier)
    if error:
        return None, None, None, "请输入正确的用户名或邮箱"
    return "username", username, username_key, None


def _email_code_digest(purpose, email_key, code):
    payload = f"{purpose}|{email_key}|{code}".encode("utf-8")
    return hmac.new(
        AUTH_SECRET_KEY.encode("utf-8"),
        payload,
        hashlib.sha256,
    ).hexdigest()


def _new_email_code():
    return f"{secrets.randbelow(1_000_000):06d}"


def _verification_email_content(code, purpose, *, language="zh-CN"):
    purpose_title = {
        "register": "注册",
        "reset": "重置密码",
        "bind": "绑定邮箱",
    }.get(purpose, "邮箱验证")

    subject = f"DMate - {purpose_title}验证码"
    text_content = (
        f"你的验证码是：{code}\n\n"
        "验证码 10 分钟内有效。\n"
        "如果不是你本人操作，请忽略这封邮件。\n\n"
        "如果收件箱中没有看到邮件，请检查垃圾邮件箱。"
    )
    html_content = f"""<!doctype html>
<html lang="zh-CN">
  <body style="margin:0;padding:24px;background:#f6f7f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#111827;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;padding:28px;">
      <div style="font-size:22px;font-weight:700;margin-bottom:18px;">DMate</div>
      <div style="font-size:15px;line-height:1.7;margin-bottom:12px;">你的{purpose_title}验证码是：</div>
      <div style="font-size:32px;font-weight:700;letter-spacing:8px;margin:18px 0 22px;">{code}</div>
      <div style="font-size:14px;line-height:1.7;color:#4b5563;">验证码 10 分钟内有效。如果不是你本人操作，请忽略这封邮件。</div>
      <div style="font-size:13px;line-height:1.7;color:#6b7280;margin-top:18px;">未收到邮件时，请同时检查垃圾邮件箱。</div>
    </div>
  </body>
</html>"""
    if normalize_language(language) == "en":
        english_purpose = {"register": "registration", "reset": "password reset", "bind": "email linking"}.get(purpose, "email verification")
        subject = f"DMate - {english_purpose.capitalize()} code"
        text_content = (f"Your verification code is: {code}\n\n"
                        "This code expires in 10 minutes.\n"
                        "If you did not request it, you can ignore this email.\n\n"
                        "If the email is missing from your inbox, please check your spam folder.")
        html_content = (html_content.replace('lang="zh-CN"', 'lang="en"')
                        .replace(f"你的{purpose_title}验证码是：", f"Your {english_purpose} code is:")
                        .replace("验证码 10 分钟内有效。如果不是你本人操作，请忽略这封邮件。", "This code expires in 10 minutes. If you did not request it, you can ignore this email.")
                        .replace("未收到邮件时，请同时检查垃圾邮件箱。", "If the email is missing, please also check your spam folder."))
    return subject, text_content, html_content


def _send_via_brevo(email, subject, text_content, html_content):
    if not BREVO_CONFIGURED:
        raise RuntimeError("Brevo is not configured")

    response = requests.post(
        BREVO_API_URL,
        headers={
            "accept": "application/json",
            "api-key": BREVO_API_KEY,
            "content-type": "application/json",
        },
        json={
            "sender": {
                "name": BREVO_SENDER_NAME,
                "email": BREVO_SENDER_EMAIL,
            },
            "to": [{"email": email}],
            "subject": subject,
            "textContent": text_content,
            "htmlContent": html_content,
        },
        timeout=(5, 15),
    )
    if response.status_code < 200 or response.status_code >= 300:
        body = (response.text or "").replace("\n", " ")[:500]
        raise RuntimeError(
            f"Brevo returned HTTP {response.status_code}: {body}"
        )


def _send_via_smtp(email, subject, text_content):
    if not SMTP_CONFIGURED:
        raise RuntimeError("SMTP fallback is not configured")

    msg = EmailMessage()
    msg["From"] = f"{SMTP_FROM_NAME} <{SMTP_FROM_EMAIL}>"
    msg["To"] = email
    msg["Subject"] = subject
    msg.set_content(text_content)

    context = ssl.create_default_context()
    if SMTP_USE_SSL:
        with smtplib.SMTP_SSL(
            SMTP_HOST,
            SMTP_PORT,
            context=context,
            timeout=15,
        ) as smtp:
            smtp.login(SMTP_USERNAME, SMTP_PASSWORD)
            smtp.send_message(msg)
    else:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as smtp:
            smtp.ehlo()
            smtp.starttls(context=context)
            smtp.ehlo()
            smtp.login(SMTP_USERNAME, SMTP_PASSWORD)
            smtp.send_message(msg)


def _send_verification_email(email, code, purpose, *, language="zh-CN"):
    if not EMAIL_DELIVERY_CONFIGURED:
        raise RuntimeError("email delivery is not configured")

    subject, text_content, html_content = _verification_email_content(code, purpose, language=language)

    # 主通道：Brevo。只有 Brevo 失败时才尝试原 QQ/SMTP。
    if BREVO_CONFIGURED:
        try:
            _send_via_brevo(email, subject, text_content, html_content)
            return "brevo"
        except Exception as exc:
            print(f"Brevo 邮件发送失败，准备尝试 SMTP 备用通道：{repr(exc)}")
            if not SMTP_CONFIGURED:
                raise

    if SMTP_CONFIGURED:
        _send_via_smtp(email, subject, text_content)
        return "smtp"

    raise RuntimeError("no email delivery provider is configured")


def _email_unavailable_response():
    return jsonify({
        "ok": False,
        "emailConfigured": False,
        "error": "邮箱验证码服务尚未配置，请检查 Brevo 或 SMTP 环境变量",
    }), 503


def _email_code_send_limit(cur, purpose, email_key, user_id=None):
    params = [purpose, email_key]
    user_clause = ""
    if user_id is not None:
        user_clause = " AND user_id = %s"
        params.append(int(user_id))

    cur.execute(
        f"""
        SELECT created_at
        FROM dm_email_codes
        WHERE purpose = %s AND email_key = %s{user_clause}
        ORDER BY created_at DESC
        LIMIT 1
        """,
        tuple(params),
    )
    latest = cur.fetchone()
    if latest and latest.get("created_at"):
        age = time.time() - latest["created_at"].timestamp()
        if age < EMAIL_CODE_RESEND_SECONDS:
            wait = max(1, int(EMAIL_CODE_RESEND_SECONDS - age + 0.999))
            return False, f"请 {wait} 秒后再发送验证码"

    params = [purpose, email_key]
    user_clause = ""
    if user_id is not None:
        user_clause = " AND user_id = %s"
        params.append(int(user_id))
    cur.execute(
        f"""
        SELECT COUNT(*) AS count
        FROM dm_email_codes
        WHERE purpose = %s
          AND email_key = %s{user_clause}
          AND created_at > NOW() - INTERVAL '1 hour'
        """,
        tuple(params),
    )
    count = int((cur.fetchone() or {}).get("count") or 0)
    if count >= EMAIL_CODE_MAX_PER_HOUR:
        return False, "验证码发送次数过多，请稍后再试"
    return True, None


def _latest_email_code(cur, purpose, email_key, user_id=None, username_key=None):
    clauses = [
        "purpose = %s",
        "email_key = %s",
        "consumed_at IS NULL",
    ]
    params = [purpose, email_key]
    if user_id is not None:
        clauses.append("user_id = %s")
        params.append(int(user_id))
    elif purpose in {"reset", "bind"}:
        clauses.append("user_id IS NULL")
    if username_key is not None:
        clauses.append("username_key = %s")
        params.append(username_key)

    cur.execute(
        f"""
        SELECT id, code_digest, attempts, expires_at
        FROM dm_email_codes
        WHERE {' AND '.join(clauses)}
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE
        """,
        tuple(params),
    )
    return cur.fetchone()


def _verify_email_code(cur, purpose, email_key, supplied_code, user_id=None, username_key=None):
    code = re.sub(r"\D", "", str(supplied_code or ""))
    if len(code) != 6:
        return None, "请输入 6 位邮箱验证码"

    row = _latest_email_code(
        cur,
        purpose,
        email_key,
        user_id=user_id,
        username_key=username_key,
    )
    if not row:
        return None, "请先发送邮箱验证码"
    if row.get("expires_at") and row["expires_at"].timestamp() < time.time():
        return None, "验证码已过期，请重新发送"
    attempts = int(row.get("attempts") or 0)
    if attempts >= EMAIL_CODE_MAX_ATTEMPTS:
        return None, "验证码错误次数过多，请重新发送"

    expected = _email_code_digest(purpose, email_key, code)
    if not hmac.compare_digest(str(row.get("code_digest") or ""), expected):
        cur.execute(
            "UPDATE dm_email_codes SET attempts = attempts + 1 WHERE id = %s",
            (int(row["id"]),),
        )
        return None, "验证码不正确"

    return int(row["id"]), None


def _current_auth_user():
    user_id = session.get("user_id")
    if not isinstance(user_id, int):
        return None
    if not _ensure_auth_schema():
        raise AuthBackendUnavailable()

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, username, email, email_key, email_verified_at,
                           recovery_code_hash, auth_version
                    FROM dm_users
                    WHERE id = %s
                    """,
                    (user_id,),
                )
                user = cur.fetchone()
                if not user:
                    return None

                current_version = int(user.get("auth_version") or 1)
                session_version = session.get("auth_version")
                if isinstance(session_version, int):
                    if session_version != current_version:
                        session.clear()
                        return None
                else:
                    # 兼容本功能上线前签发的旧登录 Cookie。
                    # 重置密码后，旧 Cookie 不能被升级为新的登录版本。
                    if current_version != 1:
                        session.clear()
                        return None
                    session["auth_version"] = current_version

                return user
    except Exception as exc:
        print(f"读取登录用户失败：{repr(exc)}")
        raise AuthBackendUnavailable() from exc


def _sync_row_for_user(user_id):
    with _auth_connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO dm_user_data (user_id)
                VALUES (%s)
                ON CONFLICT (user_id) DO NOTHING
                """,
                (user_id,),
            )
            cur.execute(
                """
                SELECT data, revision, updated_at
                FROM dm_user_data
                WHERE user_id = %s
                """,
                (user_id,),
            )
            return cur.fetchone()


def _normalize_sync_part_names(raw_value):
    if raw_value is None:
        return []
    if isinstance(raw_value, str):
        values = raw_value.split(",")
    elif isinstance(raw_value, (list, tuple, set)):
        values = raw_value
    else:
        return []

    allowed = ("sessions", "learning", "drawings", "appearance")
    result = []
    seen = set()
    for raw in values:
        value = str(raw or "").strip()
        if value in allowed and value not in seen:
            seen.add(value)
            result.append(value)
    return result


def _sync_manifest_from_data(data):
    snapshot = data if isinstance(data, dict) else {}
    manifest = {}
    for key in ("sessions", "learning", "drawings", "appearance"):
        section = snapshot.get(key)
        if section is None:
            payload = b"null"
        else:
            payload = json.dumps(
                section,
                ensure_ascii=False,
                separators=(",", ":"),
                sort_keys=True,
            ).encode("utf-8")
        manifest[key] = {
            "hash": hashlib.sha256(payload).hexdigest(),
            "bytes": len(payload),
        }
    return manifest


@app.route("/auth/me", methods=["GET"])
def auth_me():
    if not AUTH_CONFIGURED:
        return jsonify({
            "ok": True,
            "configured": False,
            "emailConfigured": EMAIL_DELIVERY_CONFIGURED,
            "authenticated": False,
        })
    if not _ensure_auth_schema():
        return _auth_unavailable_response()

    user = _current_auth_user()
    if not user:
        session.clear()
        return jsonify({
            "ok": True,
            "configured": True,
            "emailConfigured": EMAIL_DELIVERY_CONFIGURED,
            "authenticated": False,
        })

    return jsonify({
        "ok": True,
        "configured": True,
        "emailConfigured": EMAIL_DELIVERY_CONFIGURED,
        "authenticated": True,
        "user": {
            "username": user["username"],
            "email": user.get("email") or "",
        },
        "hasRecoveryCode": bool(user.get("recovery_code_hash")),
        "hasVerifiedEmail": bool(user.get("email_verified_at") and user.get("email")),
    })


@app.route("/auth/email/send-code", methods=["POST"])
def auth_send_email_code():
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not EMAIL_DELIVERY_CONFIGURED:
        return _email_unavailable_response()
    if not _auth_rate_allowed("send-email-code"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    purpose = str(payload.get("purpose") or "").strip().lower()
    email, email_key, error = _normalize_email(payload.get("email"))
    if error:
        return jsonify({"ok": False, "error": error}), 400
    if purpose not in {"register", "reset", "bind"}:
        return jsonify({"ok": False, "error": "验证码用途不正确"}), 400

    user_id = None
    username_key = None

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                # 清理过期很久的验证码记录，避免表无限增长。
                cur.execute("""
                    DELETE FROM dm_email_codes
                    WHERE created_at < NOW() - INTERVAL '2 days'
                       OR (consumed_at IS NOT NULL AND consumed_at < NOW() - INTERVAL '1 day')
                """)

                if purpose == "register":
                    username, username_key, username_error = _normalize_username(payload.get("username"))
                    if username_error:
                        return jsonify({"ok": False, "error": username_error}), 400
                    cur.execute(
                        "SELECT 1 FROM dm_users WHERE username_key = %s",
                        (username_key,),
                    )
                    if cur.fetchone():
                        return jsonify({"ok": False, "error": "这个用户名已经被使用"}), 409
                    cur.execute(
                        "SELECT 1 FROM dm_users WHERE email_key = %s",
                        (email_key,),
                    )
                    if cur.fetchone():
                        return jsonify({"ok": False, "error": "这个邮箱已经绑定了账号"}), 409

                elif purpose == "reset":
                    cur.execute(
                        "SELECT id FROM dm_users WHERE email_key = %s AND email_verified_at IS NOT NULL",
                        (email_key,),
                    )
                    target = cur.fetchone()
                    if not target:
                        # 不暴露某个邮箱是否存在；前端统一提示检查邮箱/垃圾箱。
                        return jsonify({
                            "ok": True,
                            "expiresIn": EMAIL_CODE_TTL_SECONDS,
                            "resendAfter": EMAIL_CODE_RESEND_SECONDS,
                        })
                    user_id = int(target["id"])

                else:  # bind
                    user = _current_auth_user()
                    if not user:
                        session.clear()
                        return jsonify({"ok": False, "error": "请先登录"}), 401
                    user_id = int(user["id"])
                    cur.execute(
                        "SELECT id FROM dm_users WHERE email_key = %s AND id <> %s",
                        (email_key, user_id),
                    )
                    if cur.fetchone():
                        return jsonify({"ok": False, "error": "这个邮箱已经绑定了其他账号"}), 409

                allowed, limit_error = _email_code_send_limit(
                    cur, purpose, email_key, user_id=user_id
                )
                if not allowed:
                    return jsonify({"ok": False, "error": limit_error}), 429

                code = _new_email_code()
                digest = _email_code_digest(purpose, email_key, code)
                cur.execute(
                    """
                    INSERT INTO dm_email_codes (
                        purpose, email, email_key, username_key, user_id,
                        code_digest, expires_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s,
                            NOW() + (%s * INTERVAL '1 second'))
                    """,
                    (
                        purpose,
                        email,
                        email_key,
                        username_key,
                        user_id,
                        digest,
                        EMAIL_CODE_TTL_SECONDS,
                    ),
                )
                _send_verification_email(email, code, purpose, language=request_language(request))
    except AuthBackendUnavailable:
        raise
    except Exception as exc:
        print(f"发送邮箱验证码失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "验证码发送失败，请稍后再试"}), 502

    return jsonify({
        "ok": True,
        "expiresIn": EMAIL_CODE_TTL_SECONDS,
        "resendAfter": EMAIL_CODE_RESEND_SECONDS,
    })


@app.route("/auth/register", methods=["POST"])
def auth_register():
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not EMAIL_DELIVERY_CONFIGURED:
        return _email_unavailable_response()
    if not _auth_rate_allowed("register"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    username, username_key, error = _normalize_auth_credentials(payload)
    if error:
        return jsonify({"ok": False, "error": error}), 400
    email, email_key, email_error = _normalize_email(payload.get("email"))
    if email_error:
        return jsonify({"ok": False, "error": email_error}), 400
    email_code = str(payload.get("emailCode") or "").strip()
    password = str(payload.get("password") or "")

    password_hash = generate_password_hash(password, method="scrypt")
    recovery_code = _new_recovery_code()
    recovery_code_hash = generate_password_hash(
        _normalize_recovery_secret(recovery_code),
        method="scrypt",
    )

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT 1 FROM dm_users WHERE username_key = %s",
                    (username_key,),
                )
                if cur.fetchone():
                    return jsonify({"ok": False, "error": "这个用户名已经被使用"}), 409
                cur.execute(
                    "SELECT 1 FROM dm_users WHERE email_key = %s",
                    (email_key,),
                )
                if cur.fetchone():
                    return jsonify({"ok": False, "error": "这个邮箱已经绑定了账号"}), 409

                code_id, verify_error = _verify_email_code(
                    cur,
                    "register",
                    email_key,
                    email_code,
                    username_key=username_key,
                )
                if verify_error:
                    return jsonify({"ok": False, "error": verify_error}), 400

                cur.execute(
                    """
                    INSERT INTO dm_users (
                        username, username_key, email, email_key, email_verified_at,
                        password_hash, recovery_code_hash, recovery_code_created_at
                    )
                    VALUES (%s, %s, %s, %s, NOW(), %s, %s, NOW())
                    RETURNING id, username, email, auth_version
                    """,
                    (
                        username,
                        username_key,
                        email,
                        email_key,
                        password_hash,
                        recovery_code_hash,
                    ),
                )
                user = cur.fetchone()
                cur.execute(
                    "INSERT INTO dm_user_data (user_id) VALUES (%s)",
                    (user["id"],),
                )
                cur.execute(
                    "UPDATE dm_email_codes SET consumed_at = NOW() WHERE id = %s",
                    (code_id,),
                )
    except Exception as exc:
        if getattr(exc, "sqlstate", None) == "23505":
            return jsonify({"ok": False, "error": "用户名或邮箱已经被使用"}), 409
        print(f"注册失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "注册失败，请稍后再试"}), 500

    session.clear()
    session["user_id"] = int(user["id"])
    session["auth_version"] = int(user.get("auth_version") or 1)
    session.permanent = True
    return jsonify({
        "ok": True,
        "configured": True,
        "emailConfigured": EMAIL_DELIVERY_CONFIGURED,
        "authenticated": True,
        "user": {
            "username": user["username"],
            "email": user.get("email") or email,
        },
        "revision": 0,
        "hasRecoveryCode": True,
        "hasVerifiedEmail": True,
        # 注册时赠送的明文恢复码只返回这一次，数据库只保存 scrypt 哈希。
        "recoveryCode": recovery_code,
    })


@app.route("/auth/login", methods=["POST"])
def auth_login():
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not _auth_rate_allowed("login"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    kind, identifier, identifier_key, error = _normalize_login_credentials(payload)
    if error:
        return jsonify({"ok": False, "error": error}), 400
    password = str(payload.get("password") or "")

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                if kind == "email":
                    cur.execute(
                        """
                        SELECT id, username, email, password_hash,
                               recovery_code_hash, auth_version
                        FROM dm_users
                        WHERE email_key = %s
                        """,
                        (identifier_key,),
                    )
                else:
                    cur.execute(
                        """
                        SELECT id, username, email, password_hash,
                               recovery_code_hash, auth_version
                        FROM dm_users
                        WHERE username_key = %s
                        """,
                        (identifier_key,),
                    )
                user = cur.fetchone()
                if not user or not check_password_hash(user["password_hash"], password):
                    return jsonify({"ok": False, "error": "用户名/邮箱或密码不正确"}), 401
    except Exception as exc:
        print(f"登录查询失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "登录失败，请稍后再试"}), 500

    session.clear()
    session["user_id"] = int(user["id"])
    session["auth_version"] = int(user.get("auth_version") or 1)
    session.permanent = True
    return jsonify({
        "ok": True,
        "configured": True,
        "emailConfigured": EMAIL_DELIVERY_CONFIGURED,
        "authenticated": True,
        "user": {
            "username": user["username"],
            "email": user.get("email") or "",
        },
        "hasRecoveryCode": bool(user.get("recovery_code_hash")),
        "hasVerifiedEmail": bool(user.get("email")),
    })


@app.route("/auth/email/bind", methods=["POST"])
def auth_bind_email():
    """旧账号绑定邮箱，或已绑定账号更换邮箱。需要当前密码 + 邮箱验证码。"""
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not EMAIL_DELIVERY_CONFIGURED:
        return _email_unavailable_response()
    if not _auth_rate_allowed("bind-email"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    user = _current_auth_user()
    if not user:
        session.clear()
        return jsonify({"ok": False, "error": "请先登录"}), 401

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    password = str(payload.get("password") or "")
    email, email_key, error = _normalize_email(payload.get("email"))
    email_code = str(payload.get("emailCode") or "").strip()
    if error:
        return jsonify({"ok": False, "error": error}), 400
    if not password:
        return jsonify({"ok": False, "error": "请输入当前密码"}), 400

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT password_hash FROM dm_users WHERE id = %s",
                    (int(user["id"]),),
                )
                row = cur.fetchone()
                if not row or not check_password_hash(row["password_hash"], password):
                    return jsonify({"ok": False, "error": "密码不正确"}), 401

                cur.execute(
                    "SELECT id FROM dm_users WHERE email_key = %s AND id <> %s",
                    (email_key, int(user["id"])),
                )
                if cur.fetchone():
                    return jsonify({"ok": False, "error": "这个邮箱已经绑定了其他账号"}), 409

                code_id, verify_error = _verify_email_code(
                    cur,
                    "bind",
                    email_key,
                    email_code,
                    user_id=int(user["id"]),
                )
                if verify_error:
                    return jsonify({"ok": False, "error": verify_error}), 400

                cur.execute(
                    """
                    UPDATE dm_users
                    SET email = %s,
                        email_key = %s,
                        email_verified_at = NOW()
                    WHERE id = %s
                    RETURNING email
                    """,
                    (email, email_key, int(user["id"])),
                )
                updated = cur.fetchone()
                cur.execute(
                    "UPDATE dm_email_codes SET consumed_at = NOW() WHERE id = %s",
                    (code_id,),
                )
    except Exception as exc:
        if getattr(exc, "sqlstate", None) == "23505":
            return jsonify({"ok": False, "error": "这个邮箱已经绑定了其他账号"}), 409
        print(f"绑定邮箱失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "绑定邮箱失败，请稍后再试"}), 500

    return jsonify({
        "ok": True,
        "email": updated.get("email") or email,
        "hasVerifiedEmail": True,
    })


@app.route("/auth/recovery-code", methods=["POST"])
def auth_recovery_code():
    """已登录用户输入当前密码后，自行设置/修改恢复码。"""
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not _auth_rate_allowed("recovery-code"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    user = _current_auth_user()
    if not user:
        session.clear()
        return jsonify({"ok": False, "error": "请先登录"}), 401

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    password = str(payload.get("password") or "")
    new_recovery_code = _normalize_recovery_secret(payload.get("newRecoveryCode"))

    if not password:
        return jsonify({"ok": False, "error": "请输入当前密码"}), 400
    if not _valid_custom_recovery_code(new_recovery_code):
        return jsonify({
            "ok": False,
            "error": "新恢复码需为 8–64 个字符，且不能包含控制字符",
        }), 400

    recovery_hash = generate_password_hash(new_recovery_code, method="scrypt")

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT password_hash FROM dm_users WHERE id = %s",
                    (int(user["id"]),),
                )
                row = cur.fetchone()
                if not row or not check_password_hash(row["password_hash"], password):
                    return jsonify({"ok": False, "error": "密码不正确"}), 401

                cur.execute(
                    """
                    UPDATE dm_users
                    SET recovery_code_hash = %s,
                        recovery_code_created_at = NOW()
                    WHERE id = %s
                    """,
                    (recovery_hash, int(user["id"])),
                )
    except Exception as exc:
        print(f"修改恢复码失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "修改恢复码失败，请稍后再试"}), 500

    return jsonify({
        "ok": True,
        "hasRecoveryCode": True,
    })


@app.route("/auth/recover-password-email", methods=["POST"])
def auth_recover_password_email():
    """使用已验证邮箱 + 6 位验证码重置密码。成功后自动登录。"""
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not EMAIL_DELIVERY_CONFIGURED:
        return _email_unavailable_response()
    if not _auth_rate_allowed("recover-password-email"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    email, email_key, error = _normalize_email(payload.get("email"))
    email_code = str(payload.get("emailCode") or "").strip()
    new_password = str(payload.get("newPassword") or "")
    if error:
        return jsonify({"ok": False, "error": error}), 400
    if len(new_password) < 8 or len(new_password) > 128:
        message = "新密码不能少于 8 位" if len(new_password) < 8 else "新密码不能超过 128 位"
        return jsonify({"ok": False, "error": message}), 400

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, username, email, recovery_code_hash, auth_version
                    FROM dm_users
                    WHERE email_key = %s AND email_verified_at IS NOT NULL
                    """,
                    (email_key,),
                )
                user = cur.fetchone()
                if not user:
                    return jsonify({"ok": False, "error": "邮箱或验证码不正确"}), 401

                code_id, verify_error = _verify_email_code(
                    cur,
                    "reset",
                    email_key,
                    email_code,
                    user_id=int(user["id"]),
                )
                if verify_error:
                    return jsonify({"ok": False, "error": verify_error}), 400

                new_password_hash = generate_password_hash(new_password, method="scrypt")
                cur.execute(
                    """
                    UPDATE dm_users
                    SET password_hash = %s,
                        auth_version = auth_version + 1
                    WHERE id = %s
                    RETURNING id, username, email, recovery_code_hash, auth_version
                    """,
                    (new_password_hash, int(user["id"])),
                )
                updated = cur.fetchone()
                cur.execute(
                    "UPDATE dm_email_codes SET consumed_at = NOW() WHERE id = %s",
                    (code_id,),
                )
    except Exception as exc:
        print(f"邮箱重置密码失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "重置密码失败，请稍后再试"}), 500

    session.clear()
    session["user_id"] = int(updated["id"])
    session["auth_version"] = int(updated.get("auth_version") or 1)
    session.permanent = True
    return jsonify({
        "ok": True,
        "authenticated": True,
        "user": {
            "username": updated["username"],
            "email": updated.get("email") or email,
        },
        "hasRecoveryCode": bool(updated.get("recovery_code_hash")),
        "hasVerifiedEmail": True,
    })


@app.route("/auth/recover-password", methods=["POST"])
def auth_recover_password():
    """使用用户名 + 恢复码重置密码。不会找回旧密码。"""
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not _auth_rate_allowed("recover-password"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    username = str(payload.get("username") or "").strip()
    recovery_code = _normalize_recovery_secret(payload.get("recoveryCode"))
    new_password = str(payload.get("newPassword") or "")

    if not re.fullmatch(r"[\w.\-\u4e00-\u9fff]{2,32}", username, flags=re.UNICODE):
        return jsonify({"ok": False, "error": "请输入正确的用户名"}), 400
    if not recovery_code:
        return jsonify({"ok": False, "error": "请输入恢复码"}), 400
    if len(new_password) < 8 or len(new_password) > 128:
        message = "新密码不能少于 8 位" if len(new_password) < 8 else "新密码不能超过 128 位"
        return jsonify({"ok": False, "error": message}), 400

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, username, email, recovery_code_hash, auth_version
                    FROM dm_users
                    WHERE username_key = %s
                    """,
                    (username.casefold(),),
                )
                user = cur.fetchone()

                if not user or not _recovery_code_matches(
                    user.get("recovery_code_hash"), recovery_code
                ):
                    return jsonify({
                        "ok": False,
                        "error": "用户名或恢复码不正确",
                    }), 401

                new_password_hash = generate_password_hash(
                    new_password, method="scrypt"
                )
                cur.execute(
                    """
                    UPDATE dm_users
                    SET password_hash = %s,
                        auth_version = auth_version + 1
                    WHERE id = %s
                    RETURNING id, username, email, recovery_code_hash, auth_version
                    """,
                    (new_password_hash, int(user["id"])),
                )
                updated = cur.fetchone()
    except Exception as exc:
        print(f"重置密码失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "重置密码失败，请稍后再试"}), 500

    session.clear()
    session["user_id"] = int(updated["id"])
    session["auth_version"] = int(updated.get("auth_version") or 1)
    session.permanent = True

    return jsonify({
        "ok": True,
        "authenticated": True,
        "user": {
            "username": updated["username"],
            "email": updated.get("email") or "",
        },
        "hasRecoveryCode": bool(updated.get("recovery_code_hash")),
        "hasVerifiedEmail": bool(updated.get("email")),
    })


@app.route("/auth/logout", methods=["POST"])
def auth_logout():
    # 只退出当前浏览器；账号和云端学习数据仍然保留。
    session.clear()
    return jsonify({"ok": True})


@app.route("/auth/delete-account", methods=["POST"])
def auth_delete_account():
    """
    永久注销当前账号。

    - 必须处于登录状态；
    - 必须再次输入当前密码；
    - 删除 dm_users 后，dm_user_data / 已关联验证码通过 ON DELETE CASCADE 一并删除；
    - 当前浏览器本地 localStorage/IndexedDB 不在服务器端删除。
    """
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()
    if not _auth_rate_allowed("delete-account"):
        return jsonify({"ok": False, "error": "操作过于频繁，请稍后再试"}), 429
    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    authenticated_user = _current_auth_user()
    if not authenticated_user:
        session.clear()
        return jsonify({"ok": False, "error": "请先登录"}), 401
    user_id = int(authenticated_user["id"])

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    password = str(payload.get("password") or "")
    if not password:
        return jsonify({"ok": False, "error": "请输入当前密码"}), 400

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, username, password_hash
                    FROM dm_users
                    WHERE id = %s
                    """,
                    (user_id,),
                )
                user = cur.fetchone()

                if not user:
                    session.clear()
                    return jsonify({"ok": False, "error": "账号不存在或已被注销"}), 401

                if not check_password_hash(user["password_hash"], password):
                    return jsonify({"ok": False, "error": "密码不正确"}), 401

                cur.execute(
                    "DELETE FROM dm_users WHERE id = %s RETURNING id",
                    (user_id,),
                )
                deleted = cur.fetchone()
                if not deleted:
                    return jsonify({"ok": False, "error": "注销失败，请稍后再试"}), 500
    except Exception as exc:
        print(f"注销账号失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "注销账号失败，请稍后再试"}), 500

    session.clear()
    return jsonify({
        "ok": True,
        "deleted": True,
    })


@app.route("/sync", methods=["GET", "PUT"])
def sync_user_data():
    if not AUTH_CONFIGURED or not _ensure_auth_schema():
        return _auth_unavailable_response()

    user = _current_auth_user()
    if not user:
        return jsonify({"ok": False, "error": "请先登录"}), 401

    user_id = int(user["id"])

    if request.method == "GET" and "sinceRevision" in request.args:
        def delta_response(payload, status=200):
            response = jsonify({**payload, "partialUpdates": True})
            response.status_code = status
            response.headers["Cache-Control"] = "no-store"
            return response

        try:
            raw_revision = request.args.get("sinceRevision", "")
            if (not re.fullmatch(r"[0-9]{1,19}", raw_revision)
                    or int(raw_revision) > 9223372036854775807):
                raise ValueError("invalid_revision")
            since_revision = int(raw_revision)
            allowed = ("sessions", "learning", "drawings", "appearance")
            raw_parts = request.args.get("parts", "sessions,learning,drawings")
            if len(raw_parts) > 128:
                raise ValueError("invalid_parts")
            selected_parts = list(dict.fromkeys(part.strip() for part in raw_parts.split(",")))
            if not selected_parts or any(part not in allowed for part in selected_parts):
                raise ValueError("invalid_parts")
            raw_hashes = request.args.get("knownHashes", "{}")
            if len(raw_hashes) > 1024:
                raise ValueError("invalid_hashes")
            known_hashes = json.loads(raw_hashes)
            if (not isinstance(known_hashes, dict)
                    or any(key not in allowed or not isinstance(value, str)
                           or not re.fullmatch(r"[a-fA-F0-9]{64}", value)
                           for key, value in known_hashes.items())):
                raise ValueError("invalid_hashes")
            known_hashes = {key: value.lower() for key, value in known_hashes.items()}
        except (TypeError, ValueError, OverflowError):
            return delta_response({"ok": False, "error": "同步版本、分段或摘要无效"}, 400)

        try:
            with _auth_connect() as conn:
                with conn.cursor() as cur:
                    # The CASE avoids returning/detoasting the JSONB when the
                    # revision is unchanged. A changed snapshot and its revision
                    # come from one row/statement, even during concurrent writes.
                    cur.execute(
                        """SELECT revision, updated_at,
                                  CASE WHEN revision > %s THEN data ELSE NULL END AS data
                           FROM dm_user_data WHERE user_id = %s""",
                        (since_revision, user_id),
                    )
                    row = cur.fetchone()
            revision = int(row["revision"] or 0) if row else 0
            if revision <= since_revision:
                return delta_response({"ok": True, "delta": True,
                                       "revision": revision, "changed": False})
            snapshot = row["data"] if isinstance(row.get("data"), dict) else {}
            manifest = _sync_manifest_from_data(snapshot)
            changed_parts = [part for part in selected_parts
                             if manifest[part]["hash"] != known_hashes.get(part)]
            return delta_response({
                "ok": True, "delta": True, "revision": revision, "changed": True,
                "data": {part: snapshot.get(part) for part in changed_parts},
                "parts": manifest, "changedParts": changed_parts,
                "updatedAt": row["updated_at"].isoformat() if row.get("updated_at") else None,
            })
        except Exception as exc:
            print(f"增量读取云端同步失败：{repr(exc)}")
            return delta_response({"ok": False, "error": "读取云端更新失败"}, 500)

    if request.method == "GET" and request.args.get("revisionOnly") == "1":
        # 每 1.2 秒仅查询整数 revision；不能频繁读取整份 JSON 再哈希。
        try:
            with _auth_connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT revision FROM dm_user_data WHERE user_id = %s",
                        (user_id,),
                    )
                    revision_row = cur.fetchone()
            return jsonify({
                "ok": True,
                "revision": int(revision_row["revision"] or 0) if revision_row else 0,
                "partialUpdates": True,
            })
        except Exception as exc:
            print(f"检查云端同步版本失败：{repr(exc)}")
            return jsonify({"ok": False, "error": "检查云端版本失败"}), 500

    if request.method == "GET":
        try:
            row = _sync_row_for_user(user_id)
            requested_parts = _normalize_sync_part_names(request.args.get("parts"))
            expected_raw = request.args.get("expectedRevision")
            expected_revision = int(expected_raw) if expected_raw is not None else None
        except (TypeError, ValueError):
            return jsonify({"ok": False, "error": "同步版本号无效"}), 400
        except Exception as exc:
            print(f"读取云端数据失败：{repr(exc)}")
            return jsonify({"ok": False, "error": "读取云端数据失败"}), 500

        actual_revision = int(row["revision"] or 0)
        # manifest 和分段查询都绑定某一版本。变化后返回冲突而不是回传
        # 新版本号 + 老的请求分段，防止被误标为已完整同步。
        if expected_revision is not None and expected_revision != actual_revision:
            return jsonify({
                "ok": False, "conflict": True,
                "error": "查询期间云端数据已更新，请重新获取版本",
                "revision": actual_revision,
            }), 409

        manifest = _sync_manifest_from_data(row["data"] or {})
        if request.args.get("manifestOnly") == "1":
            return jsonify({"ok": True, "revision": actual_revision, "parts": manifest,
                            "partialUpdates": True})

        return jsonify({
            "ok": True,
            "data": ({
                key: (row["data"] or {}).get(key)
                for key in requested_parts
            } if requested_parts else (row["data"] or {})),
            "revision": actual_revision,
            "updatedAt": row["updated_at"].isoformat() if row.get("updated_at") else None,
            "parts": manifest,
            "partialUpdates": True,
        })

    if not request.is_json:
        return jsonify({"ok": False, "error": "请求格式不正确"}), 400

    payload = request.get_json(silent=True)
    payload = payload if isinstance(payload, dict) else {}
    data = payload.get("data")
    partial_parts = None
    if "parts" in payload:
        raw_parts = payload.get("parts")
        allowed_parts = {"sessions", "learning", "drawings", "appearance"}
        if (not isinstance(raw_parts, list) or not raw_parts
                or any(not isinstance(part, str) or part not in allowed_parts for part in raw_parts)
                or len(set(raw_parts)) != len(raw_parts)):
            return jsonify({"ok": False, "error": "同步分段格式不正确"}), 400
        partial_parts = list(raw_parts)
    if payload.get("force"):
        return jsonify({"ok": False, "error": "不支持强制覆盖云端数据，请合并后重试"}), 400

    try:
        raw_revision = payload.get("baseRevision", 0)
        if isinstance(raw_revision, bool) or not isinstance(raw_revision, (int, str)):
            raise ValueError("invalid_sync_revision")
        base_revision = int(raw_revision)
    except (TypeError, ValueError, OverflowError):
        base_revision = -1

    if not isinstance(data, dict):
        return jsonify({"ok": False, "error": "同步数据格式不正确"}), 400
    if partial_parts is not None:
        allowed_data_keys = set(partial_parts) | {"schemaVersion"}
        if (any(part not in data for part in partial_parts)
                or any(key not in allowed_data_keys for key in data)):
            return jsonify({"ok": False, "error": "同步分段内容不完整"}), 400
    if base_revision < 0:
        return jsonify({"ok": False, "error": "同步版本号不正确"}), 400

    try:
        encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except Exception:
        return jsonify({"ok": False, "error": "同步数据无法序列化"}), 400

    if len(encoded) > MAX_SYNC_JSON_BYTES:
        return jsonify({"ok": False, "error": "同步数据过大，请先清理部分历史记录"}), 413

    try:
        with _auth_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO dm_user_data (user_id)
                    VALUES (%s)
                    ON CONFLICT (user_id) DO NOTHING
                    """,
                    (user_id,),
                )

                cur.execute(
                    """
                    SELECT data, revision
                    FROM dm_user_data
                    WHERE user_id = %s
                    FOR UPDATE
                    """,
                    (user_id,),
                )
                current = cur.fetchone()
                stored_data = data
                if current and int(current["revision"] or 0) == base_revision:
                    current_data = current["data"] if isinstance(current["data"], dict) else {}
                    if partial_parts is not None:
                        stored_data = dict(current_data)
                        for part in partial_parts:
                            stored_data[part] = data[part]
                        if "schemaVersion" in data:
                            stored_data["schemaVersion"] = data["schemaVersion"]
                    from concept_notebook import preserve_legacy_notebook
                    stored_data = preserve_legacy_notebook(stored_data, current_data)
                    if len(json.dumps(stored_data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")) > MAX_SYNC_JSON_BYTES:
                        conn.rollback()
                        return jsonify({"ok": False, "error": "同步数据过大，请先清理部分历史记录"}), 413

                cur.execute(
                    """
                    UPDATE dm_user_data
                    SET data = %s,
                        revision = revision + 1,
                        updated_at = NOW()
                    WHERE user_id = %s AND revision = %s
                    RETURNING revision, updated_at
                    """,
                    (Jsonb(stored_data), user_id, base_revision),
                )

                updated = cur.fetchone()

                if not updated:
                    cur.execute(
                        """
                        SELECT data, revision, updated_at
                        FROM dm_user_data
                        WHERE user_id = %s
                        """,
                        (user_id,),
                    )
                    cloud = cur.fetchone()
                    conn.rollback()
                    return jsonify({
                        "ok": False,
                        "conflict": True,
                        "error": "云端数据已经被其他设备更新",
                        "data": cloud["data"] or {},
                        "revision": int(cloud["revision"] or 0),
                        "updatedAt": cloud["updated_at"].isoformat() if cloud.get("updated_at") else None,
                        "parts": _sync_manifest_from_data(cloud["data"] or {}),
                    }), 409

        return jsonify({
            "ok": True,
            "revision": int(updated["revision"]),
            "updatedAt": updated["updated_at"].isoformat() if updated.get("updated_at") else None,
            "parts": _sync_manifest_from_data(stored_data),
        })
    except Exception as exc:
        print(f"写入云端数据失败：{repr(exc)}")
        return jsonify({"ok": False, "error": "同步失败，请稍后再试"}), 500


@app.route("/robots.txt")
def robots_txt():
    """Expose public crawler guidance at the domain root."""
    response = app.send_static_file("robots.txt")
    response.headers["Content-Type"] = "text/plain; charset=utf-8"
    response.headers["Cache-Control"] = "public, max-age=3600"
    return response


@app.route("/sitemap.xml")
def sitemap_xml():
    """Serve the canonical public entry point to Baidu and other crawlers."""
    response = app.send_static_file("sitemap.xml")
    response.headers["Content-Type"] = "application/xml; charset=utf-8"
    response.headers["Cache-Control"] = "public, max-age=3600"
    return response


_OTHER_SEARCH_ICON_USER_AGENT = re.compile(
    r"Googlebot|Google\s+Favicon|GoogleOther|Google-InspectionTool|"
    r"DuckDuckBot|YandexBot|Baiduspider|Sogou|Bytespider|PetalBot", re.IGNORECASE
)


def _search_favicon_base():
    # Favicon fetchers do not always identify themselves as Bing crawlers.
    # Give the shared fallback the same opaque artwork; keep other identified
    # search crawlers on their established, explicitly declared resource set.
    return ("dmate-search-v53" if _OTHER_SEARCH_ICON_USER_AGENT.search(
        request.headers.get("User-Agent", "")) else "dmate-bing-v55")


def _search_favicon_response(suffix, content_type):
    response = app.send_static_file(f"icons/{_search_favicon_base()}{suffix}")
    response.headers["Content-Type"] = content_type
    response.headers["Cache-Control"] = "public, max-age=300, must-revalidate"
    response.vary.add("User-Agent")
    return response


@app.route("/favicon.ico")
def favicon_ico():
    """A consistent, opaque DMate favicon for indexers and browser fallbacks."""
    return _search_favicon_response(".ico", "image/x-icon")


@app.route("/apple-touch-icon.png")
@app.route("/apple-touch-icon-precomposed.png")
def apple_touch_icon_root():
    """Unidentified favicon fetchers use the same opaque fallback everywhere."""
    return _search_favicon_response("-192.png", "image/png")


@app.route("/favicon-16.png")
def favicon_png_16_root():
    return _search_favicon_response("-16.png", "image/png")


@app.route("/favicon-32.png")
def favicon_png_32_root():
    return _search_favicon_response("-32.png", "image/png")


@app.route("/favicon-64.png")
def favicon_png_root():
    """Search bots and Safari can fetch the same clearly branded PNG."""
    return _search_favicon_response("-64.png", "image/png")


@app.route("/favicon-48.png")
@app.route("/favicon-96.png")
@app.route("/favicon-192.png")
@app.route("/favicon.png")
def search_favicon_png_root():
    """Opaque, independently rendered sizes for search-result icon fetching."""
    size = {"/favicon-48.png": 48, "/favicon-96.png": 96}.get(request.path, 192)
    return _search_favicon_response(f"-{size}.png", "image/png")


@app.route("/DMate.mobileconfig")
def ios_ipados_webclip_profile():
    """Download the DMate full-screen Home Screen Web Clip for iPhone/iPad."""
    icon_path = os.path.join(app.static_folder, "icons", "dmate-app-v52-512.png")
    profile_bytes = build_ios_webclip_profile(icon_path)
    response = make_response(profile_bytes)
    response.headers["Content-Type"] = "application/x-apple-aspen-config"
    response.headers["Content-Disposition"] = 'attachment; filename="DMate-iPhone-iPad-fullscreen.mobileconfig"'
    response.headers["Cache-Control"] = "public, max-age=3600"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.route("/service-worker.js")
def retire_legacy_dmate_service_worker():
    """Give *already installed* PWA workers an update that unregisters them.

    DMate no longer registers any service worker or offers PWA installation.
    Returning 404 here can leave old registrations serving cached HTML offline.
    """
    response = app.send_static_file("legacy-worker-retire.js")
    response.headers["Content-Type"] = "application/javascript; charset=utf-8"
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    response.headers["Service-Worker-Allowed"] = "/"
    return response


def _web_client_template_context():
    # 普通 Android 浏览器显示 APK 下载入口；已安装的 APK 隐藏重复入口。
    # APK 自己追加 DMateAndroid/<version> UA，可据此隐藏网页内的下载入口。
    user_agent = request.headers.get("User-Agent", "")
    is_android = bool(re.search(r"Android", user_agent, re.IGNORECASE))
    is_ios = bool(re.search(r"iPhone|iPad|iPod|Macintosh.*Mobile", user_agent, re.IGNORECASE))
    is_mac_safari = bool(re.search(r"Macintosh|Mac OS X", user_agent, re.IGNORECASE)
        and re.search(r"Safari/", user_agent, re.IGNORECASE)
        and not re.search(r"Chrome/|Chromium/|CriOS/|Edg/|OPR/|Firefox/|FxiOS/", user_agent, re.IGNORECASE))
    is_dmate_android_app = bool(re.search(r"DMateAndroid/", user_agent, re.IGNORECASE))
    is_dmate_desktop_app = bool(re.search(r"DMateDesktop/", user_agent, re.IGNORECASE))
    is_android_browser = is_android and not is_dmate_android_app
    is_windows_browser = bool(re.search(r"Windows", user_agent, re.IGNORECASE) and not is_dmate_desktop_app)
    # Desktop Firefox on any OS shares the exact Windows Edge favicon tags.
    # Android Fennec, Safari, search crawler, and packaged-app icons are separate.
    is_desktop_firefox = bool(not is_android and not is_ios
        and not is_dmate_android_app and not is_dmate_desktop_app
        and re.search(r"Firefox/", user_agent, re.IGNORECASE))
    # Include general Google fetchers and the legacy Google Favicon identifier.
    # All receive opaque search artwork, even with Windows/Android/Safari UA
    # tokens, while browser-specific tab icons stay intact.
    is_search_crawler = bool(re.search(
        r"bingbot|adidxbot|BingPreview|MicrosoftPreview|msnbot|"
        r"Googlebot|Google\s+Favicon|GoogleOther|Google-InspectionTool|"
        r"DuckDuckBot|YandexBot|Baiduspider|Sogou|Bytespider|PetalBot",
        user_agent, re.IGNORECASE))
    is_android_edge = bool(is_android_browser and re.search(r"EdgA/|Edg/|Edge/", user_agent, re.IGNORECASE))
    is_android_firefox = bool(is_android_browser and re.search(r"Firefox/|Fennec/", user_agent, re.IGNORECASE))

    return {
        "is_android": is_android,
        "is_ios": is_ios,
        "is_mac_safari": is_mac_safari,
        "is_search_crawler": is_search_crawler,
        "is_android_browser": is_android_browser,
        "is_windows_browser": is_windows_browser,
        "is_desktop_firefox": is_desktop_firefox,
        "is_android_edge": is_android_edge,
        "is_android_firefox": is_android_firefox,
        "is_dmate_android_app": is_dmate_android_app,
        "is_dmate_desktop_app": is_dmate_desktop_app,
        "search_favicon_base": _search_favicon_base(),
    }


@app.route("/offline")
@app.route("/static/offline.html")
def offline_learning_workspace():
    """Serve the self-contained local learning workspace."""
    with app.open_resource("static/offline.html") as source:
        html = source.read().decode("utf-8")
    favicon = render_template("_favicon_links.html", **_web_client_template_context())
    response = make_response(html.replace("<!-- DMATE_CURRENT_ONLINE_FAVICON -->", favicon, 1))
    response.vary.add("User-Agent")
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.route("/offline-service-worker.js")
def offline_learning_service_worker():
    """Serve the offline worker at the origin root so it can control navigation."""
    response = app.send_static_file("offline-service-worker.js")
    response.headers["Content-Type"] = "application/javascript; charset=utf-8"
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.route("/web-version")
def web_application_revision():
    """Report the live deployed web/backend revision without caching."""
    revision = (_RUNTIME_SOURCE.get("manifest_sha256")
        if _RUNTIME_SOURCE.get("status") == "ok" else None)
    response = jsonify({"revision": revision})
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return response


@app.route("/")
def home():
    # 首页直接注入与 teaching.py / app.py 共用的 knowledge_graph.json，
    # 避免前端再维护一份硬编码图谱而产生不同步。
    # 客户端通过远程网页获取新功能：不允许 WebView 缓存旧 HTML
    # 和旧 script.js 版本号，否则新版交互即使上线也可能不生效。
    # Resolve only the current signed session's identity for local first-paint
    # visuals. No email or learning state is exposed by this bootstrap hint.
    try:
        appearance_user = _current_auth_user()
        appearance_owner = str(appearance_user["username"]) if appearance_user else None
    except AuthBackendUnavailable:
        appearance_owner = None
    response = make_response(render_template(
        "index.html",
        dmate_initial_appearance_owner=appearance_owner,
        knowledge_graph_data=KNOWLEDGE_GRAPH_DATA,
        exercise_intent_rules=EXERCISE_INTENT_RULES,
        dmate_web_revision=(_RUNTIME_SOURCE.get("manifest_sha256")
            if _RUNTIME_SOURCE.get("status") == "ok" else None),
        **_web_client_template_context(),
    ))
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    # The favicon and native-client controls depend on the request's platform.
    response.vary.add("User-Agent")
    return response



_EXERCISE_ANSWER_PATTERN = re.compile(
    r"\[\[WRONGBOOK_ANSWER\]\]([\s\S]*?)\[\[/WRONGBOOK_ANSWER\]\]",
    re.IGNORECASE
)


def _split_exercise_answer(reply):
    """
    从 AI 出题回复中提取系统隐藏答案。
    返回：(用户可见回复, 最终答案)
    """
    if not isinstance(reply, str):
        return "", ""

    match = _EXERCISE_ANSWER_PATTERN.search(reply)

    if not match:
        return reply.strip(), ""

    answer = match.group(1).strip()

    visible = _EXERCISE_ANSWER_PATTERN.sub(
        "",
        reply
    ).strip()

    return visible, answer


def _looks_like_generated_question_reply(text):
    value = str(text or "").strip()

    if not value:
        return False

    if re.search(
        r"【(?:题目|练习题)】"
        r"|(?:^|\n)\s*#{1,4}\s*(?:题目|练习题)\s*(?:\n|$)"
        r"|(?:^|\n)\s*\*\*(?:题目|练习题)[:：]?\*\*"
        r"|(?:^|\n)\s*(?:题目|练习题)\s*[:：]?\s*(?:\n|$)"
        r"|(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*|__)?\[?(?:Question|Exercise)\]?(?:\*\*|__)?\s*(?::|\n|$)",
        value,
        flags=re.MULTILINE | re.IGNORECASE
    ):
        return True

    parenthesized = re.findall(
        r"(?:^|\n)\s*[（(]\s*\d{1,2}\s*[)）]\s*\S+",
        value,
        flags=re.MULTILINE
    )

    numbered = re.findall(
        r"(?:^|\n)\s*\d{1,2}\s*[、.．]\s*\S+",
        value,
        flags=re.MULTILINE
    )

    has_problem_language = bool(
        re.search(
            r"(?:设|已知|给定|请回答|回答以下|回答下列|求|判断|写出|计算|证明)"
            r"|\b(?:let|given|suppose|find|determine|calculate|compute|prove|show|construct)\b",
            value, re.I
        )
    )

    return bool(
        has_problem_language
        and (
            len(parenthesized) >= 2
            or len(numbered) >= 2
        )
    )


def _extract_generated_question(reply):
    """
    从 AI 练习回复中只提取题目本身。
    不依赖固定题型/知识点，支持单题、多小问、带/不带“题目”标题。
    """
    value = str(reply or "").strip()

    if not value:
        return ""

    heading_patterns = (
        r"(?:^|\n)[ \t]*(?:#{1,4}[ \t]*)?(?:\*\*|__)?[ \t]*\[(?:Question|Exercise)\][ \t]*(?:\*\*|__)?[ \t]*:?[ \t]*",
        r"(?:^|\n)[ \t]*#{1,4}[ \t]*(?:Question|Exercise)[ \t]*:?[ \t]*(?:\n|$)",
        r"(?:^|\n)[ \t]*(?:\*\*|__)[ \t]*(?:Question|Exercise)[ \t]*:?[ \t]*(?:\*\*|__)[ \t]*",
        r"(?:^|\n)[ \t]*(?:Question|Exercise)[ \t]*(?::[ \t]*|\n|$)",
        # 先匹配完整加粗标题，避免只吃掉【题目】后留下一个孤立的 **。
        r"(?:^|\n)\s*(?:\*\*|__)\s*【(?:题目|练习题)】\s*(?:\*\*|__)\s*",
        r"【(?:题目|练习题)】",
        r"(?:^|\n)\s*#{1,4}\s*(?:题目|练习题)\s*(?:\n|$)",
        r"(?:^|\n)\s*(?:\*\*|__)\s*(?:题目|练习题)[:：]?\s*(?:\*\*|__)\s*",
        r"(?:^|\n)\s*(?:题目|练习题)\s*[:：]\s*",
        r"(?:^|\n)\s*(?:题目|练习题)\s*(?:\n|$)",
    )

    best = None

    for pattern in heading_patterns:
        match = re.search(pattern, value, flags=re.MULTILINE | re.IGNORECASE)
        if match and (best is None or match.start() < best.start()):
            best = match

    if best:
        value = value[best.end():].strip()
    else:
        start_patterns = (
            r"(?:^|\n)\s*(?=(?:Let|Given|Suppose|Consider|Find|Calculate|Compute|Determine|Prove|Show|Construct|How many)\b)",
            r"(?:^|\n)\s*(?=设)",
            r"(?:^|\n)\s*(?=已知)",
            r"(?:^|\n)\s*(?=给定)",
            r"(?:^|\n)\s*(?=下列)",
            r"(?:^|\n)\s*(?=在.{0,50}(?:图|集合|关系|系统|空间|序列|网络|情形)中)",
            r"(?:^|\n)\s*(?=求(?:解|证|出|$))",
            r"(?:^|\n)\s*(?=证明)",
            r"(?:^|\n)\s*(?=计算)",
            r"(?:^|\n)\s*(?=判断)",
        )

        start = None
        for pattern in start_patterns:
            match = re.search(pattern, value, flags=re.MULTILINE | re.IGNORECASE)
            if match and (start is None or match.start() < start.start()):
                start = match

        if start and start.start() > 0:
            prefix = value[:start.start()].strip()
            if (
                len(prefix) <= 180
                and re.search(
                    r"(?:好的|没问题|可以|这次|给你|我来|我们来|先来|出一道|练习一下|下面是)"
                    r"|\b(?:sure|certainly|okay|here is|here's|here are)\b",
                    prefix, re.I
                )
            ):
                value = value[start.start():].strip()

    # The model may repeat its private answer under a Markdown or bracketed
    # heading outside WRONGBOOK_ANSWER. Never include that section in the
    # visible question. Require an actual heading boundary, so question text
    # such as “答案个数是多少” or “过程是否唯一” remains part of the problem.
    section_name = (
        r"(?:参考答案|详细解析|解题过程|答案|解析|解答|过程|"
        r"思考提示|思路提示|解题提示|小提示|关键提示|方法提示|解题思路|提示|思路|"
        r"reference answer|final answer|answer|solution|explanation|analysis|reasoning|hint|proof)"
    )
    wrapped_section = (
        rf"(?:【[ \t]*{section_name}[ \t]*[:：]?[ \t]*】|"
        rf"\[[ \t]*{section_name}[ \t]*[:：]?[ \t]*\]|"
        rf"（[ \t]*{section_name}[ \t]*[:：]?[ \t]*）|"
        rf"\([ \t]*{section_name}[ \t]*[:：]?[ \t]*\))"
    )
    section_label = rf"(?:{wrapped_section}|{section_name})"
    section_heading = (
        rf"(?:\*\*[ \t]*{section_label}[ \t]*[:：]?[ \t]*\*\*|"
        rf"__[ \t]*{section_label}[ \t]*[:：]?[ \t]*__|"
        rf"(?:\*\*|__)[ \t]*{section_name}[ \t]*[:：]|"
        rf"{wrapped_section}|{section_name}(?=[ \t]*(?:[:：]|\r?$)))"
    )
    stop_patterns = (
        rf"(?:^|\n)[ \t]*(?:-{{3,}}[ \t]*\n[ \t]*)?"
        rf"(?:#{{1,6}}[ \t]*)?{section_heading}",
        r"(?:^|\n)\s*答\s*[:：]",
        r"(?:^|\n)\s*(?:你先|请先|先尝试|可以先|做完后|卡住了|如果卡住|把答案发给我|告诉我你的进度).{0,220}$",
        r"(?:^|\n)\s*(?:Try it yourself|Give it a try|Let me know if|Tell me when).{0,220}$",
    )

    stop_index = len(value)
    for pattern in stop_patterns:
        match = re.search(
            pattern,
            value,
            flags=re.IGNORECASE | re.MULTILINE
        )
        if match:
            stop_index = min(stop_index, match.start())

    value = value[:stop_index].strip()
    value = _EXERCISE_ANSWER_PATTERN.sub("", value).strip()

    # 清掉标题切割后偶发残留的 Markdown 装饰，例如单独一行的 ** / __ / ---。
    value = re.sub(
        r"^(?:\s*(?:\*\*|__|[-—_=]{3,})\s*\n)+",
        "",
        value
    )
    value = re.sub(
        r"(?:\n\s*(?:\*\*|__|[-—_=]{3,})\s*)+$",
        "",
        value
    ).strip()

    value = value[:MAX_MESSAGE_CHARS].strip()

    # AI 返回“暂时无法出题”等拒绝/故障文字时，绝不能把它登记成题目。
    # 标题【题目】本身不能证明内容是题目；必须同时有可执行的数学任务。
    if len(value) < 7:
        return ""
    if re.search(
        r"^(?:抱歉|对不起|很抱歉|无法|不能|暂时不能|暂时无法|出题失败|生成失败|"
        r"没有可用题目|未能生成|目前没有|请稍后|请重试|服务异常|错误[:：]|error\b|"
        r"sorry\b|I (?:am sorry|cannot|can't|could not|couldn't)\b|unable to\b|please try again\b)",
        value,
        flags=re.IGNORECASE,
    ):
        return ""
    if re.search(
        r"(?:无法|不能|未能|暂时).{0,16}(?:生成|提供|给出|出).{0,8}(?:题目|练习题|题)"
        r"|(?:请重新出题|请稍后重试|服务暂时不可用)",
        value[:180],
    ):
        return ""
    if re.search(r"^(?:好的|没问题|收到)[！!。，,\s]*$", value):
        return ""
    # 避免把用户的“出一道难题”命令回声、知识点介绍或闲聊存入错题本。
    # 对纯符号、选择/填空、证明/构造、图论和自然语言题面均保留兼容。
    has_action = bool(re.search(
        r"(?:求|计算|证明|求证|判断|判定|确定|写出|列出|找出|求解|解出|"
        r"构造|设计|画出|标出|绘制|给出|推导|枚举|统计|化简|转换|化为|填写|"
        r"选择|选出|试问|问[:：]?|回答下列|回答以下|以下哪|下列哪|"
        r"是否|多少(?:个|种|条|次)?|几种|几条|几人|有几|使得|满足)"
        r"|\b(?:find|calculate|compute|prove|show|determine|decide|list|write|construct|draw|"
        r"count|evaluate|simplify|choose|select|how many|what is|what are|whether)\b",
        value, re.I,
    ))
    has_math_context = bool(re.search(
        r"(?:集合|关系|函数|映射|图|树|顶点|边|整数|素数|质数|同余|"
        r"整除|矩阵|代数|群|环|序列|数列|递推|排列|组合|计数|鸽巢|"
        r"逻辑|真值|谓词|命题|元素|路径|回路|概率|算法|公式|方程|"
        r"gcd|lcm|最短路|欧拉|哈密顿|\\[a-zA-Z]+|"
        r"[A-Za-z]\s*(?:\^|_|=|∈|\()|\d+)"
        r"|\b(?:sets?|relations?|functions?|graphs?|trees?|vertices|edges?|integers?|matrices|"
        r"matrix|permutations?|combinations?|logic|propositions?|paths?|cycles?|equations?)\b",
        value, re.I,
    ))
    if not (has_action and (has_math_context or len(value) >= 24)):
        return ""
    return value


def _clean_answer_only(text):
    """
    最后一道保险：答案区只保留“答案”，不把解析/理由混进去。
    """
    value = str(text or "").strip()

    if not value:
        return ""

    # 去掉常见开场。
    value = re.sub(
        r"^(?:(?:好的[，,。\s]*)?(?:以下是|最终答案(?:是|为)?)[：:\s]*|(?:The )?(?:final )?answer\s*:\s*)",
        "",
        value,
        flags=re.IGNORECASE
    ).strip()

    # 如果模型仍偷偷附带解析，从这些标题开始截断。
    cut_patterns = [
        r"\n\s*(?:#{1,6}\s*)?(?:解析|理由|过程|推导|说明|易错点)\s*[:：]?",
        r"\n\s*(?:因为|所以|由.+可得)\b",
        r"\n\s*(?:#{1,6}\s*)?(?:\*\*)?\[?(?:Explanation|Reasoning|Derivation|Proof|Analysis)\]?(?:\*\*)?\s*(?::|\n|$)",
    ]

    cut_index = len(value)

    for pattern in cut_patterns:
        match = re.search(pattern, value, flags=re.IGNORECASE)
        if match:
            cut_index = min(cut_index, match.start())

    return value[:cut_index].strip()


def _exercise_math_content_valid(question, answer):
    """拒绝缺失公式占位符和明显自相矛盾的图论前提。

    这里只做零成本、可确定的错误检查；它不是完整的数学证明器。
    """
    source = str(question or "") + "\n" + str(answer or "")
    if re.search(r"MATHPROTECTTOKEN\d+ENDTOKEN|DMATE_MATH_\d+_END", source, re.I):
        return False
    if re.search(r"(?:待补充|待填写|TODO|未生成|公式缺失|占位符|undefined|null)", source, re.I):
        return False
    # 在简单图里，不同边最多共享一个端点是定义的直接推论；
    # 绝不等价于图无四圈。屏蔽这种有明确逻辑冲突的生成题。
    if re.search(r"(?:简单无向图|无向简单图|简单图)", source):
        # 必须出现“即/等价”等因果或等价说法才判错；如果题目另外
        # 明确要求无四圈，虽然边共享限制冗余，但不是逻辑矛盾。
        misconception = (
            r"(?:任意|任何|所有)两条(?:不同|不相同|互异)?(?:的)?边"
            r".{0,20}(?:最多|至多)(?:只)?有(?:一|1)个公共(?:顶点|端点)"
            r".{0,12}(?:即|亦即|等价于|也就是说|意味着|因此)"
            r".{0,15}(?:不含|没有|不存在|无)(?:长度为|长为)?"
            r"[\s$\\]*(?:4|四).{0,6}(?:圈|环|回路)"
        )
        if re.search(misconception, source):
            return False
    # K4 自身含有长度为 4 的圈，不能用互不相交的 K4 构造无四圈图。
    # 只拦截把 K4 当作“满足无四圈条件”的肯定性构造，不拦截反例讨论。
    c4_forbidden = bool(re.search(
        r"(?:不含|没有|不存在|无)(?:长度为|长为)?[\s$\\]*(?:4|四).{0,6}(?:圈|环|回路)",
        str(question or "")
    ))
    k4_construction = bool(re.search(
        r"(?:取|选择|构造|由|并图|并集|组[成合])[^。；\n]{0,55}K[_\s{}]*4|"
        r"K[_\s{}]*4[^。；\n]{0,55}(?:不含|没有|不存在|无)[^。；\n]{0,8}(?:4|四).{0,6}(?:圈|环|回路)",
        str(answer or ""), re.I
    ))
    if c4_forbidden and k4_construction:
        return False
    return True


def _exercise_problem_complete(question, answer):
    """保守检查条件不全、多个小问却只有一个占位答案的情况。"""
    text = str(question or "").strip()
    value = str(answer or "").strip()
    if not text or not value:
        return False
    # 仅拦截明确要求从具体图求数值，却没有提供任何图结构信息的题。
    if (re.search(r"(?:求|计算|写出).{0,24}(?:最短路|最短路径|邻接矩阵|色多项式)", text)
            and re.search(r"图\s*[A-Z]", text, flags=re.IGNORECASE)
            and not re.search(r"边集|顶点集|边为|顶点为|相邻|邻接关系|完全图|圈图|环图|路径图|"
                              r"有向图.*边|无向图.*边|矩阵为|\{\s*[v\d]", text)):
        return False
    items = re.findall(r"(?:^|\n)\s*[（(]\s*(\d+)\s*[)）]", text)
    if len(set(items)) >= 2:
        # 多小问必须逐问给出实际答案；不能以一项数值或“略”蒙混过关。
        if re.fullmatch(r"[+-]?\d+(?:\.\d+)?", value):
            return False
        answered = set(re.findall(r"(?:^|\n)\s*[（(]\s*(\d+)\s*[)）]", value))
        if not set(items).issubset(answered):
            return False
    return _exercise_math_content_valid(text, value)


def _exercise_answer_valid(answer):
    """错题本必须在首次展示前拿到非占位的隐藏答案。"""
    value = _clean_answer_only(answer).strip()
    if not value or len(value) > MAX_REFERENCE_ANSWER_CHARS:
        return False
    if re.fullmatch(
        r"(?:最终答案|答案|略|无|待定|待填写|待计算|自行计算|自行求解|"
        r"参见解析|见解析|请自行.*|无法确定|不知道|TODO|N/A|\?+|"
        r"answer|unknown|undetermined|not available|to be (?:determined|completed|calculated)|"
        r"see (?:the )?(?:explanation|solution)|(?:proof|steps?) omitted)",
        value, flags=re.IGNORECASE,
    ):
        return False
    if "[[WRONGBOOK_ANSWER" in value:
        return False
    # 模型会偶尔对含证明题返回“略（证明见解析）”，但此时系统其实
    # 尚未验证证明。不能把这种占位答案存入错题本并公开显示为正确答案。
    if re.search(
        r"(?:^|[：:、。；;\s）)])(?:略|见解析|证明见解析|参见解析|待证|证明略|步骤略)"
        r"(?:[（(]|[。；;\s]|$)", value, flags=re.I
    ):
        return False
    if re.search(r"\b(?:proof omitted|proof left to the reader|answer to be (?:completed|determined)|see (?:the )?explanation for (?:the )?answer)\b", value, re.I):
        return False
    if re.search(r"MATHPROTECTTOKEN\d+ENDTOKEN|DMATE_MATH_\d+_END", value):
        return False
    return True


def _exercise_answer_simple_consistency(question, answer):
    """核查可确定的有限关系闭包数量与单问幂模结果；无法解析则跳过。"""
    text = str(question or "")
    value = str(answer or "").strip()
    # Small, explicitly given relations are cheap to verify exactly.
    # Unknown answer notation is not rejected, but a provably wrong count is.
    closure_consistency = verify_relation_closure_count(text, value)
    if closure_consistency is False:
        return False
    # 若有多小问/中国剩余/模运算的后续条件，则不做单问幂模核验。
    if re.search(r"[（(]\s*[1-9]\s*[)）]|中国剩余|费马|\n\s*\d+[.、]", text):
        return True
    match = re.fullmatch(
        r"\s*(?:请)?(?:求|计算)\s*(\d{1,10})\s*(?:\^|\*\*|\^\{)\s*(\d{1,10})\}?"
        r"\s*(?:除以|\s*(?:mod|bmod)\s*|\\(?:mod|bmod)\s*)\s*(\d{1,10})"
        r"\s*(?:(?:的)?(?:余数|值|结果))?\s*[。.!！?？]?\s*",
        text, flags=re.IGNORECASE,
    )
    if not match or not re.fullmatch(r"[+-]?\d+", value):
        return True
    if "除以" in text and "余数" not in text:
        return True  # Ordinary division is not a modular-remainder request.
    a, b, modulus = (int(group) for group in match.groups())
    if modulus <= 0:
        return False
    # A remainder is the canonical nonnegative representative. For example,
    # 8 and -2 are congruent to 3 modulo 5, but neither is a remainder.
    result = int(value)
    if "余数" in text and not 0 <= result < modulus:
        return False
    return result % modulus == pow(a, b, modulus)


def _requested_exercise_difficulty(text):
    """提取用户真正表达的练习难度，避免把知识范围词误当成难度。

    设计原则：
    1. 只做本地正则/语义邻接判断，不调用模型，不增加网络延迟；
    2. ``初级数论 / 基础图论 / 入门集合`` 这类词优先视为知识范围，
       但 ``基础题 / 入门题 / 不难的题`` 等明确修饰题目时仍识别为简单；
    3. 多个难度要求冲突时，以用户最后一次明确要求为准；
    4. 未明确指定难度返回空串，调用方统一按中等处理。
    """
    value = normalize_user_request_text(text)
    if not value:
        return ""

    matches = []
    protected = []

    def overlaps_protected(begin, end):
        return any(begin < right and end > left for left, right in protected)

    def protect(expressions):
        for expression in expressions:
            for match in re.finditer(expression, value, flags=re.IGNORECASE):
                protected.append(match.span())

    def collect(difficulty, expressions, reserve=True, priority=0):
        for expression in expressions:
            for match in re.finditer(expression, value, flags=re.IGNORECASE):
                begin, end = match.span()
                if overlaps_protected(begin, end):
                    continue
                matches.append((begin, end, priority, difficulty))
                if reserve:
                    protected.append((begin, end))

    # 这些词本身是离散数学里的知识范围/术语，而不是用户在说“题目简单”。
    # 只保护紧邻的复合词；“基础一点的图论题”“简单的图论题”仍会被当作难度要求。
    domain_words = (
        r"离散数学|初等数论|数论|图论|集合论|集合|二元关系|关系|函数|映射|"
        r"命题逻辑|谓词逻辑|数理逻辑|逻辑|组合数学|排列组合|组合|计数|"
        r"递推关系|递推|代数结构|抽象代数|布尔代数|群论|群|环|域|格论|格|"
        r"偏序|等价关系|矩阵|邻接矩阵|树|网络|欧拉图|哈密顿图|二部图|"
        r"图同构|最短路|最小生成树|生成函数|容斥原理|鸽巢原理|同余|模运算|"
        r"欧几里得算法|中国剩余定理|rsa"
    )
    protect((
        rf"(?:基础|初级|入门)(?:{domain_words})",
        # 图论中的“简单图/简单路径”等是数学术语，绝不能把“简单”当难度。
        r"简单(?:图(?!论)|路径|通路|回路|圈|链)",
        r"\bsimple\s+(?:graphs?|paths?|cycles?)\b",
        r"\b(?:basic|elementary|introductory)\s+(?:number theory|graph theory|set theory|algebra)\b",
    ))

    # Reserve negated/qualified English requests before individual adjectives.
    collect("中等", (
        r"\b(?:not|don't make (?:it|the (?:question|problem)))\s+(?:too\s+)?(?:easy|simple)\b",
        r"\b(?:not too hard and not too easy|neither too easy nor too hard|a little harder|slightly harder)\b",
    ), priority=90)
    collect("简单", (
        r"\b(?:not|don't make (?:it|the (?:question|problem))|do not make (?:it|the (?:question|problem)))\s+(?:too\s+)?(?:hard|difficult|challenging)\b",
        r"\b(?:easy|easier|beginner|beginner-friendly)\b",
        r"\b(?:simple|basic|introductory)\s+(?:question|problem|exercise)s?\b",
    ), priority=40)
    collect("中等", (r"\b(?:medium|moderate|intermediate|standard)\b",), priority=50)
    collect("困难", (r"\b(?:hard|harder|hardest|difficult|challenging|advanced)\b",), priority=60)

    # -------- 先收集带否定/程度修饰的完整短语，避免被里面的“难/简单”二次命中 --------
    # 平衡表达、不要太简单、稍微有点难：先锁定为中等，防止后面的“简单/难”裸词拆开误判。
    collect("中等", (
        r"(?:不要|(?<![特级])别|不想要)?(?:太|过于)?难.{0,8}(?:也|又|并且|同时).{0,8}(?:不要|别)?(?:太|过于)?简单",
        r"(?:不要|(?<![特级])别|不想要)?(?:太|过于)?简单.{0,8}(?:也|又|并且|同时).{0,8}(?:不要|别)?(?:太|过于)?难",
        r"(?:不要|(?<![特级])别|不用|无需|不必)(?:出|来|给|弄|搞|做|整)?(?:一?道|一个)?(?:太|这么|那么|很|特别|过于)?(?:简单|容易)",
        r"(?:不简单|不太简单|不怎么简单|不算简单|不是很简单|没那么简单|不那么简单|不容易|不太容易)",
        r"(?:稍微|稍稍|略微|略|有点|有一点|稍)(?:有)?难(?:一?点|一点儿|点|一些|些)?",
        r"(?:稍微|稍稍|略微|略|有点|有一点|稍)(?:有)?(?:难度|挑战)(?:一?点|一点儿|点|一些|些)?",
        r"(?:稍微|稍稍|略微|略|有点|有一点|稍)(?:有)?(?:复杂|烧脑)(?:一?点|一点儿|点|一些|些)?",
        r"(?:有难度|有一点挑战|有点挑战)",
        r"(?:中等偏难|中等偏易)",
        r"(?:不简单也不难|不难也不简单|不易不难|不难不易|难易适中)",
    ), priority=90)

    # 简单：明确要求不要难、容易一些、适合新手等。
    collect("简单", (
        r"(?:不难|不太难|不怎么难|不算难|不是很难|没那么难|不那么难|并不难|不困难|不太困难|不是很困难)",
        r"(?:不要|(?<![特级])别|不用|无需|不必|(?<![特级])别给我|不要给我)(?:出|来|给|弄|搞|做|整)?(?:一?道|一个)?(?:太|这么|那么|很|特别|过于)?(?:难|困难)",
        r"难度(?:低|小|不高|不大|低一点|低一些|小一点|小一些|降一点|降低一点)",
        r"(?:降低|调低|降一降|往下调)(?:一下|一点|一些)?(?:题目)?难度",
        r"(?:难度)?(?:往简单|往容易)(?:调|降)?(?:一点|一些)?",
        r"(?:不要|(?<![特级])别|不用|无需|不必)(?:太|这么|那么|很|特别|过于)?(?:复杂|烧脑)",
        r"(?:不复杂|不太复杂|不怎么复杂|不烧脑|不太烧脑)",
        r"(?:简单|容易|轻松|友好)(?:一?点|一点儿|一些|些|点儿)?",
        r"(?:偏简单|偏易|较简单|较易|更简单|更容易)",
        r"(?:再|比(?:上一题|上题|刚才|前一题|之前))?(?:简单|容易)(?:一?点|一些|些)",
        r"(?:基础|入门|初级)(?:题|练习|难度|水平|级别|级|档|档位)",
        r"(?:简单|容易|轻松|基础|入门|初级)(?:的)?(?:题目|题|练习)(?:吧|呢|呗)?",
        r"(?:基础|入门)(?:一?点|一点儿|一些|些)",
        r"(?:新手|小白|初学者|零基础)(?:题|练习|能做|适合)",
        r"适合(?:新手|小白|初学者|入门|零基础)",
        r"(?:热身|练手|送分)(?:题|练习)",
        r"低阶(?:题|练习|难度)?",
        r"(?<![a-z])easy(?![a-z])",
    ), priority=40)

    # 中等：明确要求适中；或“稍微有点难/不要太简单”这类落在中间档的表达。
    collect("中等", (
        r"(?:中等偏难|中等偏易|中等难度|中等|适中|难度适中)",
        r"(?:普通|一般|正常|常规|标准)(?:难度|题|练习|一点|点|些)?",
        r"(?:正常点|普通点|一般点|适中一点|居中一点|中间一点)",
        r"(?:难度)?(?:居中|中间档|中间水平)",
        r"(?:期末|考试|作业|课内|课堂|常规考试)(?:水平|难度|题)",
        r"(?:中阶|中级)(?:题|练习|难度|水平|级别|级)?",
        r"(?:中等|适中|普通|一般|正常|常规|标准)(?:的)?(?:题目|题|练习)(?:吧|呢|呗)?",
        r"(?<![a-z])medium(?![a-z])|(?<![a-z])normal(?![a-z])",
    ), priority=50)

    # 困难：明确要求难、挑战、拔高、竞赛等。注意“稍微难一点”已在上面预留为中等。
    collect("困难", (
        r"(?:最高难度|最难|极难|超难|超级难|非常难|特别难|很难|巨难|变态难)",
        r"(?:困难|高难度?|高难|难度高|难度大|难度拉满)",
        r"(?:提高|调高|拉高|升高)(?:一下|一点|一些)?(?:题目)?难度",
        r"(?:难度)?(?:往难|往高)(?:调|升)?(?:一点|一些)?",
        r"(?:难一点(?:儿)?|难点儿|难一些|难些|更难|较难|偏难|再难一点(?:儿)?|再难一些)",
        r"(?:比(?:上一题|上题|刚才|前一题|之前))(?:更)?难(?:一?点|一些|些)?",
        r"(?:复杂一?点|复杂一些|偏复杂|更复杂|较复杂)",
        r"(?:挑战题|有挑战性|挑战性强|高挑战|高强度)",
        r"(?:难|困难|高难|复杂|烧脑|挑战)(?:的)?(?:题目|题|练习)(?:吧|呢|呗)?",
        r"(?:压轴|拔高|竞赛|奥赛|进阶|高阶|高级|烧脑)(?:题|练习|难度|级别|水平|级)?",
        r"(?:综合性很强|综合性强|多步推理|非平凡)(?:的)?(?:题|练习)?",
        r"(?<![a-z])hard(?![a-z])",
    ), priority=60)

    # -------- 再补最通用的裸词，但避开前面保护的学科术语和完整短语 --------
    collect("困难", (r"困难",), reserve=False, priority=10)
    collect("中等", (r"中等", r"适中"), reserve=False, priority=10)
    collect("简单", (r"简单", r"容易", r"轻松"), reserve=False, priority=10)

    if not matches:
        return ""

    # 用户后面补充的要求优先；同一位置发生重叠时，更具体的短语（priority 高）优先。
    matches.sort(key=lambda item: (item[0], item[1], item[2]))
    return matches[-1][3]


def _exercise_reference_matches(reference_teaching, generated_teaching):
    """校验“同知识点出题”是否真的保持了参照题核心考点。

    返回：(是否通过, 失败原因)。
    分类未知时不凭空断言偏题；一旦两边都能识别出知识点，就要求至少有
    一个核心知识点重合，避免“同为图论但从图同构漂到最短路”这类假匹配。
    """
    if not isinstance(reference_teaching, dict) or not isinstance(generated_teaching, dict):
        return True, ""

    expected_category = str(reference_teaching.get("category") or "").strip()
    actual_category = str(generated_teaching.get("category") or "").strip()

    expected_categories = {expected_category, *(reference_teaching.get("related_categories") or [])} - {"", "待识别"}
    actual_categories = {actual_category, *(generated_teaching.get("related_categories") or [])} - {"", "待识别"}
    if expected_categories and actual_categories and expected_categories.isdisjoint(actual_categories):
        return False, "生成的练习偏离了参照题所属模块。"

    required_points = {
        str(item).strip()
        for item in (reference_teaching.get("retest_core_points") or [])
        if str(item).strip()
    }
    expected_points = required_points or {
        str(item).strip()
        for item in (
            reference_teaching.get("focus_points")
            or reference_teaching.get("knowledge_points")
            or []
        )
        if str(item).strip()
    }
    actual_points = {
        str(item).strip()
        for item in (
            (generated_teaching.get("focus_points") or [])
            + (generated_teaching.get("knowledge_points") or [])
        )
        if str(item).strip()
    }

    # 错题本多考点复测是“全部核心考点”，不能只重合一项就放行。
    # 无结构化复测范围的普通“同知识点”请求，保留此前至少一项交集的逻辑。
    if required_points:
        missing = sorted(required_points - actual_points)
        if missing:
            return False, "复测题遗漏核心知识点：" + "、".join(missing)
    elif expected_points and actual_points and expected_points.isdisjoint(actual_points):
        return False, "生成的练习偏离了参照题核心知识点。"

    return True, ""


def _requested_reasoning_effort(text):
    """本轮显式要求模型思考档位，独立于题目难度分类。

    仅匹配带有命令意味的短语；历史题干里提到 max/high 不触发。
    """
    english = str(text or "").replace("’", "'").lower()
    english_matches = []
    for hit in re.finditer(r"\b(?:use|enable|select|switch to|set(?: it)? to)\s+(max|high)\b(?:\s+(?:reasoning|thinking)(?:\s+(?:effort|mode))?)?", english):
        prefix = english[max(0, hit.start() - 30):hit.start()]
        if re.search(r"\b(?:don't|do not|never|not|previously|earlier|last time|you did)\b[^,;.!?]*$", prefix):
            continue
        english_matches.append(hit.group(1))
    if english_matches:
        return english_matches[-1]
    value = re.sub(r"\s+", "", str(text or "").lower())
    # 先排除单纯禁止某个档位的句子，避免“不要用 max”被当成启用 max。
    patterns = {
        "max": (
            # “出一道最高难度题”是题目难度，不是 max 思考指令。
            r"(?:请|要|必须|改用|使用|采用|开启|启用|切到|换成|按照|按|用|以|给我用)"
            r".{0,8}max(?:思考|推理|强度|档|模式)?",
            r"(?:请|要|必须|改用|使用|采用|开启|启用|切到|换成|按照|按|用|以|给我用)"
            r".{0,8}(?:最高|最大)(?:思考|推理|强度|档|模式)",
            r"(?:max|最高|最大)(?:思考|推理|强度|档|模式)(?:来|去|处理|求解|解答|解析)",
        ),
        "high": (
            r"(?:请|要|必须|改用|使用|采用|开启|启用|切到|换成|按照|按|用|以|给我用)"
            r".{0,8}high(?:思考|推理|强度|档|模式)?",
            r"high(?:思考|推理|强度|档|模式)(?:来|去|处理|求解|解答|解析)",
        ),
    }
    matched = []
    for effort, expressions in patterns.items():
        for expr in expressions:
            for hit in re.finditer(expr, value, re.I):
                vicinity = value[max(0, hit.start()-10):hit.end()]
                # 区分“你刚才用 high 而不是 max”（描述）和“现在改用 max”（命令）。
                if re.search(r"(?:不要|别|不用|禁止|无需|不准|而不是|不是)(?:.{0,5})(?:max|high|最高|最大)", vicinity):
                    continue
                if re.search(r"(?:你刚才|刚才|之前|上次|先前|刚刚).{0,5}(?:用|使用)(?:high|max)", vicinity) and not re.search(r"请|现在|改用|换成|接下来|必须", vicinity):
                    continue
                matched.append((hit.end(), effort))
    if not matched:
        return ""
    return max(matched)[1]


def _parse_english_requested_outputs(instruction):
    """Keep answer disclosure opt-in, with local negation and deferred scopes."""
    text = str(instruction or "").replace("’", "'").lower()
    result = {"answer": False, "explanation": False, "knowledge": False}
    terms = {
        "answer": r"\b(?:answers?|results?|solutions?)\b",
        "explanation": r"\b(?:explanations?|reasoning|steps|derivations?|proofs?|(?:worked|full|complete|detailed) solutions?)\b",
        "knowledge": r"\b(?:topics?|concepts?|knowledge points?|learning objectives?)\b",
    }
    clauses = re.split(r"[,;.!?\n]|\bbut\b", text)
    answer_forbidden = False
    for clause in clauses:
        only_question = bool(re.search(r"\b(?:only (?:the )?(?:question|problem|exercise|hint)s?|(?:question|problem|exercise|hint)s? only)\b", clause))
        only_answer = bool(re.search(r"\b(?:only (?:the )?(?:final )?answer|answer only)\b", clause))
        later = bool(re.search(r"\b(?:later|after(?:wards)?|once|when|until)\b", clause))
        review_own = bool(re.search(r"\b(?:check|grade|review|mark)\b.{0,30}\bmy\b", clause))
        for key, term in terms.items():
            hits = list(re.finditer(term, clause))
            if not hits:
                continue
            # A ban scopes over a joined list: "without answers or explanations".
            negative = any(re.search(r"\b(?:no|without|don't|do not|never|omit|exclude|hide)\b", clause[:hit.start()]) for hit in hits)
            positive = any(re.search(r"\b(?:with|include|including|provide|give|show|add|attach|list|identify|explain|want|need)\b", clause[:hit.start()]) for hit in hits)
            if negative or only_question or (only_answer and key == "explanation"):
                result[key] = False
                if key == "answer" and negative:
                    answer_forbidden = True
            elif positive and not later and not review_own:
                result[key] = True
                if key == "answer":
                    answer_forbidden = False
            elif key == "answer" and (later or review_own):
                result[key] = False
                answer_forbidden = True
        if (re.search(r"\b(?:explain|solve) (?:it|the (?:question|problem|exercise))\b", clause)
                and not later and not review_own and not only_question
                and not re.search(r"\b(?:don't|do not|never|without)\b", clause)):
            result["explanation"] = True
        if result["explanation"] and not answer_forbidden:
            result["answer"] = True
    if answer_forbidden:
        result["answer"] = False
        result["explanation"] = False
    return result


def _parse_requested_outputs(instruction):
    """Read independent output requests and their local negation/future scopes.

    Only the current *instruction* is inspected, never the old problem statement.
    A prohibition on explaining must not suppress a separately requested answer,
    and a promise to review later must not trigger immediate answer disclosure.
    """
    # Do not erase English word boundaries before checking output requests.
    if re.search(r"[A-Za-z]{2}", str(instruction or "")) and not re.search(r"[\u4e00-\u9fff]", str(instruction or "")):
        return _parse_english_requested_outputs(instruction)
    text = re.sub(r"\s+", "", normalize_user_request_text(instruction))
    empty = {"answer": False, "explanation": False, "knowledge": False}
    if not text:
        return empty
    if re.search(
        r"(?:出题|生成题).{0,12}(?:功能|代码|错误|bug|逻辑|机制|为什么|怎么不行)"
        r"|(?:讲讲|讨论|解释).{0,30}(?:出题|生成题|出.{0,8}题).{0,20}"
        r"(?:功能|为什么不行|问题|错误|bug)", text, re.I
    ):
        return empty

    # Clause-level parsing matters: “答案现在给，解析等我做完再说” has
    # two different temporal scopes. A blanket future/negative flag is wrong.
    parts = [p for p in re.split(r"[，,。；;！!？?]|(?=但是|(?<!不)但(?=给|不|要|是))", text) if p]
    result = dict(empty)
    answer_term = r"(?:最终答案|参考答案|正确答案|完整答案|答案|回答|解答|结果|结论)"
    solution_term = r"(?:详细解析|完整解析|解题过程|解题步骤|解法|推导过程|证明过程|完整证明|详细步骤|步骤|过程|解析|讲解|推导|求解过程)"
    answer_negative = rf"(?:不要|别|不用|无需|不需要|不必|禁止|暂不|先不|不给|不公布|别给).{{0,7}}{answer_term}"
    explanation_negative = rf"(?:不要|别|不用|无需|不需要|不必|禁止|暂不|先不|不给).{{0,7}}{solution_term}"
    answer_positive = (
        rf"(?:给出|给我|给|附上|附带|提供|输出|写出|展示|告诉我|告诉|公布|附|要|同时|并|然后|再|顺便|一起)"
        rf".{{0,13}}{answer_term}|{answer_term}.{{0,6}}(?:现在给|立即给|一起给|直接给|也给|先给|给出|附上|发给我|都给)|"
        rf"(?:题目|出题|练习|题).{{0,14}}(?:和|与|及|以及|并|同时|然后|附|带).{{0,12}}{answer_term}"
    )
    solution_positive = (
        rf"(?:给出|给我|给|附上|附带|提供|输出|写出|展示|告诉我|告诉|同时|并|然后|再|顺便|一起|带上)"
        rf".{{0,13}}{solution_term}|"
        rf"(?:并|然后|同时|顺便|再)(?:完整)?(?:解释|讲解|解答|解出来|求解|做出来|证明|分析答案)|"
        rf"(?:题目|出题|练习|题|答案|结果).{{0,12}}(?:和|与|及|以及|并|同时|附|带).{{0,10}}{solution_term}|"
        rf"{solution_term}.{{0,5}}(?:也|一起|都)?(?:给出|给我|附上|提供|写出|要)"
    )
    future_prefix = r"(?:等我|待我|我(?:先|自己|来)?(?:做|答|解|完成)|答完|写完|做完|完成后|下次|以后|稍后|晚点)"

    def deferred(clause, word_pattern):
        return bool(
            re.search(rf"{future_prefix}.{{0,18}}(?:再|才|后|然后).{{0,10}}{word_pattern}", clause)
            or re.search(rf"{word_pattern}.{{0,10}}{future_prefix}.{{0,16}}(?:再|才|说|讲|给|公布|批改|检查|评价)", clause)
            or re.search(rf"{word_pattern}.{{0,10}}(?:稍后|晚点|以后|下次)(?:再)?(?:给|说|讲|公布)", clause)
        )

    answer_is_forbidden = False
    for part in parts:
        # Only answer-related phrases trigger answer detection; do not infer
        # an answer just because the student requested a "证明题".
        neg_answer = bool(re.search(answer_negative, part)) or bool(re.search(
            rf"{answer_term}.{{0,10}}(?:都不要|均不要|不用|不需要)", part
        ))
        neg_explain = bool(re.search(explanation_negative, part)) or bool(re.search(
            rf"{solution_term}.{{0,10}}(?:都不要|均不要|不用|不需要)", part
        ))
        both_negative = bool(re.search(
            r"(?:答案|回答|解析|步骤|过程).{0,10}(?:和|与|及).{0,10}"
            r"(?:答案|回答|解析|步骤|过程).{0,5}(?:都不要|均不要)", part
        ))
        if both_negative:
            neg_answer = neg_explain = True
        only_problem = bool(re.search(
            r"(?:只|仅)(?:给|要|需|出|生成)?(?:一道|一题|一个)?(?:题目|题干|练习)(?:就行|即可|好了)?$", part
        ))
        only_hint = bool(re.search(r"(?:只|仅)(?:给|要|需)(?:我)?(?:一些|一?点)?(?:提示|思路)", part))
        only_answer = bool(re.search(r"(?:只|仅)(?:给|要|需)?(?:最后|最终|参考)?答案", part))

        answer_now = bool(re.search(answer_positive, part))
        explain_now = bool(re.search(solution_positive, part))
        answer_later = deferred(part, answer_term) or bool(re.search(
            r"(?:先出题|先给题|先给我题|出题|出一道题).{0,18}(?:之后|再|然后|并)"
            r"(?:批改|检查|点评)(?:我|我的)?(?:答案|回答)", part
        ))
        explain_later = deferred(part, solution_term)
        # “先出题，等我回答再批改” is a follow-up promise, not an answer.
        review_later = bool(re.search(
            r"(?:等我|待我|我先|我自己|我来|做完|答完|写完|之后|下次|稍后|晚点)"
            r".{0,20}(?:再|才)(?:帮我|给我|替我)?(?:批改|检查|点评|评价)", part
        ))

        if neg_answer or only_problem or only_hint:
            result["answer"] = False
            if neg_answer:
                answer_is_forbidden = True
        elif answer_now and not answer_later and not review_later:
            result["answer"] = True
            answer_is_forbidden = False
        if neg_explain or only_problem or only_hint or only_answer:
            result["explanation"] = False
        elif explain_now and not explain_later and not review_later:
            result["explanation"] = True
            # Complete solution implies disclosure of the answer unless a
            # separate, explicit no-answer instruction forbids it.
            if not neg_answer and not only_hint and not answer_is_forbidden:
                result["answer"] = True

        knowledge_positive = bool(re.search(
            r"(?:并|同时|顺便|再|附|给出|列出|告诉我|分析|说明|带上|包含|提供)"
            r".{0,14}(?:涉及的?知识点|相关知识点|考点|知识点分析|知识点|对应模块)|"
            r"(?:题目|出题).{0,8}(?:涉及|考查|对应)(?:什么|哪些)?(?:知识点|考点)", part
        ))
        if re.search(r"(?:不要|别|无需|不需要|不用).{0,5}(?:知识点|考点)",part):
            result["knowledge"] = False
        elif knowledge_positive:
            result["knowledge"] = True

    # Do not disclose a final answer if the student explicitly prohibited it.
    # “不要答案但给过程” becomes process guidance, not a solved exercise.
    if answer_is_forbidden and result["explanation"]:
        result["explanation"] = False
    return result


@app.after_request
def attach_graph_confirmation_owner(response):
    from graph_confirmation import attach_confirmation_cookie
    return attach_confirmation_cookie(response)


@app.route("/graph/session", methods=["GET"])
def graph_confirmation_session():
    from graph_confirmation import confirmation_owner
    confirmation_owner()
    response = jsonify({"ready": True})
    response.headers["Cache-Control"] = "no-store"
    return response


def _check_draft_owner_header():
    expected = request.headers.get("X-DMate-Draft-Owner")
    if expected is None:
        return None
    from urllib.parse import unquote
    try:
        expected = unquote(expected, errors="strict") if len(expected) <= 1024 else ""
    except UnicodeError:
        expected = ""
    user = _current_auth_user() if expected and len(expected) <= 256 else None
    if not user or user.get("username") != expected:
        response = jsonify({"error": "登录状态已变化，请重新登录后继续图片识别",
                            "error_code": "draft_owner_mismatch"})
        response.status_code = 401
        response.headers["Cache-Control"] = "no-store"
        return response
    return None


@app.route("/graph/source", methods=["POST"])
def restore_graph_source():
    """Rebind retained original bytes without recognizing or altering the draft."""
    rejected = _check_draft_owner_header()
    if rejected is not None:
        return rejected
    if not _check_rate_limit(_get_client_ip(), "graph_source"):
        return jsonify({"error": "原图恢复请求过于频繁，请稍后重试"}), 429
    request_id = _normalize_ocr_request_id(request.form.get("request_id"))
    source_sha = request.form.get("source_sha256", "")
    uploaded = request.files.get("image") or request.files.get("file")
    if not request_id or uploaded is None or not re.fullmatch(r"[a-f0-9]{64}", source_sha):
        return jsonify({"error": "缺少原图或有效图片任务标识"}), 400
    raw = uploaded.read(MAX_IMAGE_BYTES + 1)
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return jsonify({"error": "原图为空或超过上传上限"}), 413
    if not hmac.compare_digest(hashlib.sha256(raw).hexdigest(), source_sha):
        return jsonify({"error": "原图内容与图片任务不匹配", "error_code": "task_source_mismatch"}), 409
    from graph_confirmation import ConfirmationError, confirmation_owner, register_recognition
    from image_evidence import decode_document_image
    try:
        image = decode_document_image(raw, max_pixels=MAX_IMAGE_PIXELS)
        image.close()
        register_recognition(confirmation_owner(), request_id, source_sha)
    except ConfirmationError as exc:
        return jsonify({"error": exc.message, "error_code": exc.code}), exc.status
    except (ValueError, TypeError, OSError):
        return jsonify({"error": "原图无法读取，请重新选择图片"}), 400
    response = jsonify({"ok": True, "request_id": request_id, "source_sha256": source_sha})
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/conversation/title", methods=["POST"])
def conversation_title():
    """Name a conversation without delaying or changing its teaching reply."""
    from conversation_titles import ConversationTitleError, MAX_REQUEST_BYTES, summarize_conversation
    if not _check_rate_limit(_get_client_ip(), "conversation_title"):
        response = jsonify({"ok": False, "code": "title_rate_limited"})
        response.status_code = 429
    elif request.content_length is not None and request.content_length > MAX_REQUEST_BYTES:
        response = jsonify({"ok": False, "code": "title_request_too_large"})
        response.status_code = 413
    else:
        try:
            result = summarize_conversation(request.get_json(silent=True))
        except ConversationTitleError as exc:
            response = jsonify({"ok": False, "code": exc.code})
            response.status_code = exc.status
        else:
            response = jsonify(result)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/notebook/analyze", methods=["POST"])
def notebook_analyze():
    """Explain only explicitly selected notes; never edit their source text."""
    from concept_notebook import NotebookError, analyze_notebook
    if not _check_rate_limit(_get_client_ip(), "notebook"):
        response = jsonify({"ok": False, "error": "概念分析过于频繁，请稍后重试。", "code": "notebook_rate_limited"})
        response.status_code = 429
    else:
        try:
            payload = request.get_json(silent=True)
            if isinstance(payload, dict):
                payload = {**payload, "language": request_language(request)}
            result = analyze_notebook(payload)
        except NotebookError as exc:
            response = jsonify({"ok": False, "error": exc.message, "code": exc.code})
            response.status_code = exc.status
        else:
            response = jsonify(result)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/drawing/guide", methods=["POST"])
def drawing_guide():
    """Explain the explicitly submitted drawing, without solving or changing it."""
    from drawing_guidance import DrawingGuidanceError, MAX_REQUEST_BYTES, guide_drawing
    if not _check_rate_limit(_get_client_ip(), "drawing_guide"):
        response = jsonify({"ok": False, "error": "画图指导过于频繁，请稍后重试。", "code": "drawing_guidance_rate_limited"})
        response.status_code = 429
    elif request.content_length is not None and request.content_length > MAX_REQUEST_BYTES:
        response = jsonify({"ok": False, "error": "画图内容过大，请分开咨询。", "code": "drawing_document_too_large"})
        response.status_code = 413
    else:
        try:
            payload = request.get_json(silent=True)
            if isinstance(payload, dict):
                payload = {**payload, "language": request_language(request)}
            result = guide_drawing(payload)
        except DrawingGuidanceError as exc:
            response = jsonify({"ok": False, "error": exc.message, "code": exc.code})
            response.status_code = exc.status
        else:
            response = jsonify(result)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/drawing/generate", methods=["POST"])
@app.route("/drawing/assist", methods=["POST"], defaults={"conversational": True})
def drawing_generate(conversational=False):
    """Return a validated diagram or a text outcome for drawing conversations."""
    from math_diagram import MathDiagramError, MAX_REQUEST_BYTES, generate_diagram
    if not _check_rate_limit(_get_client_ip(), "drawing_generate"):
        response = jsonify({"ok": False, "error": "数学图生成过于频繁，请稍后重试。", "code": "math_diagram_rate_limited"})
        response.status_code = 429
    elif request.content_length is not None and request.content_length > MAX_REQUEST_BYTES:
        response = jsonify({"ok": False, "error": "绘图要求或对话上下文过长，请精简后重试。", "code": "math_diagram_request_too_large"})
        response.status_code = 413
    else:
        try:
            payload = request.get_json(silent=True)
            if isinstance(payload, dict):
                payload = {**payload, "language": request_language(request)}
            result = generate_diagram(payload, conversational=True) if conversational else generate_diagram(payload)
        except MathDiagramError as exc:
            response = jsonify({"ok": False, "error": exc.message, "code": exc.code})
            response.status_code = exc.status
        else:
            response = jsonify(result)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/drawing/upload", methods=["POST"])
def drawing_upload():
    """Stage an actual drawing and its exact structure; do not recognize or solve."""
    from drawing_guidance import DrawingGuidanceError, MAX_DOCUMENT_BYTES, validate_drawing_upload
    from graph_confirmation import ConfirmationError, confirmation_owner, register_recognition
    try:
        if not _check_rate_limit(_get_client_ip(), "drawing_upload"):
            raise DrawingGuidanceError('drawing_upload_rate_limited', '绘图上传过于频繁，请稍后重试。', status=429)
        uploaded = request.files.get('image')
        if uploaded is None:
            raise DrawingGuidanceError('missing_drawing_image', '没有检测到绘图图片，请重试。')
        raw = uploaded.read(MAX_IMAGE_BYTES + 1)
        if not raw or len(raw) > MAX_IMAGE_BYTES:
            raise DrawingGuidanceError('invalid_drawing_image_size', '绘图图片为空或超过上传上限。', status=413)
        encoded = request.form.get('document', '')
        if len(encoded.encode()) > MAX_DOCUMENT_BYTES:
            raise DrawingGuidanceError('drawing_document_too_large', '画图内容过大，请分开上传。', status=413)
        try:
            document = json.loads(encoded, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        except (ValueError, TypeError, RecursionError) as exc:
            raise DrawingGuidanceError('invalid_drawing_document', '画图内容无法读取，请重新上传。') from exc
        document = validate_drawing_upload(raw, document, language=request_language(request))
        request_id = request.form.get('request_id', '')
        sha = hashlib.sha256(raw).hexdigest()
        register_recognition(confirmation_owner(), request_id, sha)
        response = jsonify({'ok': True, 'request_id': request_id,
                            'source_sha256': sha, 'document': document})
    except (DrawingGuidanceError, ConfirmationError) as exc:
        response = jsonify({'ok': False, 'error': exc.message, 'code': exc.code})
        response.status_code = exc.status
    response.headers['Cache-Control'] = 'no-store'
    return response


@app.route("/voice/transcribe", methods=["POST"])
def voice_transcribe():
    """Dictation only: return text to the composer, never submit it to chat."""
    from voice_input import MAX_AUDIO_BYTES, VoiceInputError, transcribe_voice
    if not _check_rate_limit(_get_client_ip(), "voice"):
        return jsonify({"ok": False, "error": "语音输入过于频繁，请稍后重试。", "code": "voice_rate_limited"}), 429
    uploaded = request.files.get("audio")
    if uploaded is None:
        return jsonify({"ok": False, "error": "没有收到录音，请重新录音。", "code": "missing_audio"}), 400
    raw = uploaded.read(MAX_AUDIO_BYTES + 1)
    try:
        result = transcribe_voice(raw, language=request_language(request))
    except VoiceInputError as exc:
        payload = {"ok": False, "error": exc.message, "code": exc.code}
        if exc.provider_code:
            payload["provider_code"] = exc.provider_code
        response = jsonify(payload)
        response.status_code = exc.status
    else:
        response = jsonify({"ok": True, **result})
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/graph/text-region", methods=["POST"])
def recognize_manual_text_region():
    """Only OCR explicitly framed pixels; never reconstruct graph topology."""
    from graph_confirmation import (ConfirmationError, confirmation_owner,
                                    require_recognition_source)
    from graph_region import RegionError, crop_region, validate_polygon
    from ocr_text_cache import TEXT_RESULT_CACHE, result_cache_key, reader_cache_tag
    if not _check_rate_limit(_get_client_ip(), "ocr"):
        return jsonify({"error": "文字区域识别过于频繁，请稍后重试"}), 429
    request_id = _normalize_ocr_request_id(request.form.get("request_id"))
    operation_id = _normalize_ocr_request_id(request.form.get("operation_id"))
    force_recognition = request.form.get('force_recognition') == '1'
    source = request.files.get("image")
    if not request_id or source is None:
        return jsonify({"error": "缺少原图或识别任务"}), 400
    raw = source.read(MAX_IMAGE_BYTES + 1)
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return jsonify({"error": "单张图片不能超过 20MB"}), 413
    source_sha = hashlib.sha256(raw).hexdigest()
    owner = confirmation_owner()
    try:
        require_recognition_source(owner, request_id, source_sha)
    except ConfirmationError as exc:
        return jsonify({"error": exc.message, "code": exc.code}), exc.status

    def cancelled_response():
        if operation_id and _ocr_is_cancelled(operation_id, owner=owner):
            _take_ocr_cancelled(operation_id, owner=owner)
            return jsonify({'cancelled': True, 'request_id': request_id,
                            'operation_id': operation_id, 'source_sha256': source_sha})
        return None

    def cache_lookup(key):
        if force_recognition:
            TEXT_RESULT_CACHE.discard(key)
            return None
        return TEXT_RESULT_CACHE.get(key)

    def text_response(payload, *, cache_hit):
        payload.update(request_id=request_id, source_sha256=source_sha, cache_hit=cache_hit)
        if operation_id:
            payload['operation_id'] = operation_id
        response = jsonify(payload)
        response.headers['Cache-Control'] = 'no-store'
        return response
    # A batch contains only explicitly framed pixels, in frame-number order.
    raw_regions = request.form.get("regions")
    if raw_regions is not None:
        from graph_region import validate_text_regions
        from ocr_runtime import recognize_text_regions, normalize_text_result, OCRError
        try:
            if len(raw_regions) > 2_000_000:
                raise RegionError("文字选区数据过大，请减少选区面积。")
            regions = validate_text_regions(json.loads(raw_regions))
        except (ValueError, TypeError, RegionError) as exc:
            return jsonify({"error": str(exc) or "文字选区无效"}), 400
        cancelled = cancelled_response()
        if cancelled is not None:
            return cancelled
        key = result_cache_key(owner, source_sha, {'mode': 'numbered_regions', 'regions': regions},
                               reader_tag=reader_cache_tag(recognize_text_regions))
        cached = cache_lookup(key)
        if cached is not None:
            cancelled = cancelled_response()
            return cancelled if cancelled is not None else text_response(cached, cache_hit=True)
        try:
            result = normalize_text_result(recognize_text_regions(raw, regions))
        except RegionError as exc:
            return jsonify({"error": str(exc)}), 400
        except OCRError as exc:
            return jsonify({"error": str(exc), "recognition_status": "failed"}), 503
        except Exception as exc:
            print(f"文字批量识别失败：{type(exc).__name__}")
            return jsonify({"error": "文字识别服务异常，请重试。", "recognition_status": "failed"}), 503
        cancelled = cancelled_response()
        if cancelled is not None:
            return cancelled
        rows = result["regions"]
        payload = {"regions": rows, "text": result["text"],
                        "text_count": result.get("text_count", 0),
                        "recognition_status": result["recognition_status"],
                        "review_count": result["review_count"],
                        "review_reasons": result["review_reasons"], "warning": result["warning"],
                        "selection_mode": "numbered_regions"}
        TEXT_RESULT_CACHE.put(key, {**payload, 'resource_metrics': result.get('resource_metrics', [])})
        cancelled = cancelled_response()
        if cancelled is not None:
            TEXT_RESULT_CACHE.discard(key)
            return cancelled
        return text_response(payload, cache_hit=False)
    raw_region = request.form.get("polygon", "")
    if len(raw_region) > 6000:
        return jsonify({"error": "选区轮廓过于复杂"}), 400
    try:
        region = validate_polygon(json.loads(raw_region))
        raw_exclusions = request.form.get("exclusions", "[]")
        if len(raw_exclusions) > 200000:
            raise RegionError("图形选区过于复杂")
        exclusions = json.loads(raw_exclusions)
        if not isinstance(exclusions, list) or len(exclusions) > 64:
            raise RegionError('图形选区数量无效。')
        exclusions = [validate_polygon(points) for points in exclusions]
        cropped = crop_region(raw, region, exclusions=exclusions)
    except (ValueError, TypeError, RegionError) as exc:
        return jsonify({"error": str(exc) or "文字选区无效"}), 400
    if not OCR_AVAILABLE or recognize_image is None:
        return jsonify({"error": "文字 OCR 暂不可用，可继续手动输入"}), 503
    cancelled = cancelled_response()
    if cancelled is not None:
        return cancelled
    try:
        # Keep the injected/runtime OCR reader for the current nextgen mode;
        # legacy mode must still use the bounded Small worker, never full layout.
        from inspect import signature, Parameter
        if graph_nextgen_enabled():
            text_reader = recognize_image
        else:
            from ocr_runtime import recognize_image as text_reader
        key = result_cache_key(owner, source_sha,
                               {'mode': 'polygon', 'polygon': region, 'exclusions': exclusions},
                               reader_tag=reader_cache_tag(text_reader))
        cached = cache_lookup(key)
        if cached is not None:
            cancelled = cancelled_response()
            return cancelled if cancelled is not None else text_response(cached, cache_hit=True)
        params = signature(text_reader).parameters
        dynamic = any(p.kind == Parameter.VAR_KEYWORD for p in params.values())
        options = {}
        if "text_only" in params or dynamic:
            options["text_only"] = True
        if "timeout_seconds" in params or dynamic:
            options["timeout_seconds"] = 45.0
        recognized = text_reader(cropped, **options)
    except Exception as exc:
        print(f"所选文字区域 OCR 失败：{type(exc).__name__}")
        return jsonify({"error": "选区文字识别未完成，可调整范围或手动输入"}), 503
    from ocr_runtime import normalize_text_result
    result = normalize_text_result(recognized)
    stages = result.get("resource_metrics") or []
    failed = next((m for m in stages if m.get("stage") == "text" and m.get("status") != "ok"), None)
    if failed:
        return jsonify({"error": "文字识别超时，请重试。" if failed.get("status") == "timeout" else "文字识别服务未完成，请稍后重试。",
                        "recognition_status": "failed"}), 503
    cancelled = cancelled_response()
    if cancelled is not None:
        return cancelled
    text = str(result.get("text") or "").strip()
    payload = {"text": text, "text_count": result.get("text_count", 0),
                    "selection_mode": "polygon",
                    "text_regions": result.get("text_evidence") or {},
                    "recognition_status": result["recognition_status"],
                    "review_count": result["review_count"],
                    "review_reasons": result["review_reasons"], "warning": result["warning"]}
    TEXT_RESULT_CACHE.put(key, {**payload, 'resource_metrics': stages})
    cancelled = cancelled_response()
    if cancelled is not None:
        TEXT_RESULT_CACHE.discard(key)
        return cancelled
    return text_response(payload, cache_hit=False)



@app.route("/graph/recognize-region", methods=["POST"])
def recognize_selected_graph_region():
    from graph_confirmation import ConfirmationError, confirmation_owner, require_recognition_source
    from graph_region import RegionError
    from graph_region_recognition import recognize_graph_region
    from graph_agent_runtime import AgentCancelled
    from graph_upload_tasks import UPLOAD_TASKS, UploadAdmissionError
    import uuid
    if not _check_rate_limit(_get_client_ip(), "ocr"):
        return jsonify({'error': '图片识别请求过于频繁，请稍后再试。'}), 429
    owner=confirmation_owner()
    request_id=_normalize_ocr_request_id(request.form.get('request_id'))
    operation_id=_normalize_ocr_request_id(request.form.get('operation_id')) or 'region-'+uuid.uuid4().hex
    image=request.files.get('image')
    if not request_id or image is None:return jsonify({'error':'缺少原图或识别任务。'}),400
    raw=image.read(MAX_IMAGE_BYTES+1)
    if not raw or len(raw)>MAX_IMAGE_BYTES:return jsonify({'error':'单张图片不能超过 20MB。'}),413
    try:
        require_recognition_source(owner,request_id,hashlib.sha256(raw).hexdigest())
        selection=request.form.get('polygon','')
        if len(selection)>6000:raise RegionError('图形轮廓过于复杂。')
        polygon=json.loads(selection)
    except ConfirmationError as exc:return jsonify({'error':exc.message,'code':exc.code}),exc.status
    except (ValueError,TypeError,RegionError):return jsonify({'error':'图形选区无效，请重新框选。'}),400
    try:
        with UPLOAD_TASKS.admit(owner,operation_id):
            result=recognize_graph_region(raw,polygon,cancelled=lambda:_ocr_is_cancelled(operation_id,owner=owner))
        if _take_ocr_cancelled(operation_id,owner=owner):return jsonify({'cancelled':True})
        result.update(request_id=request_id,operation_id=operation_id)
        return jsonify(result)
    except AgentCancelled:
        _take_ocr_cancelled(operation_id,owner=owner)
        return jsonify({'cancelled':True})
    except UploadAdmissionError:
        return jsonify({'error':'当前识别任务较多，请稍后重新识别此选区。'}),429
    except (RegionError,ValueError,TypeError,OSError):return jsonify({'error':'选区无法读取，请扩大或调整范围。'}),400
    except Exception:
        return jsonify({'error':'选区图形识别未完成，请重试。','recognition_status':'failed'}),503


@app.route("/graph/figure-type", methods=["POST"])
def recognize_manual_figure_type():
    """After manual polygon/rectangle segmentation, scan ONLY arrows + weights."""
    from graph_confirmation import (ConfirmationError, confirmation_owner,
                                    require_recognition_source)
    from graph_region import RegionError, crop_region
    from graph_layout_only import recognize_selected_graph_type
    started = time.monotonic()
    if not _check_rate_limit(_get_client_ip(), "figure_type"):
        return jsonify({"error": "图形类型扫描过于频繁，请稍后再试"}), 429
    request_id = _normalize_ocr_request_id(request.form.get("request_id"))
    image = request.files.get("image")
    if not request_id or image is None:
        return jsonify({"error": "缺少原图或图形识别任务"}), 400
    raw = image.read(MAX_IMAGE_BYTES + 1)
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return jsonify({"error": "单张图片不能超过 20MB"}), 413
    source_sha = hashlib.sha256(raw).hexdigest()
    try:
        require_recognition_source(confirmation_owner(), request_id, source_sha)
    except ConfirmationError as exc:
        return jsonify({"error": exc.message, "code": exc.code}), exc.status
    selection = request.form.get("polygon", "")
    if len(selection) > 6000:
        return jsonify({"error": "图形轮廓过于复杂"}), 400
    try:
        cropped = crop_region(raw, json.loads(selection))
    except (ValueError, TypeError, RegionError) as exc:
        return jsonify({"error": str(exc) or "图形选区无效"}), 400
    try:
        result = recognize_selected_graph_type(
            cropped, request_deadline=started + 3.55)
    except (ValueError, TypeError, OSError) as exc:
        return jsonify({"error": "所选区域不是可识别的图像",
                        "code": type(exc).__name__}), 400
    except Exception:
        result = {"directed": "unknown", "weighted": "unknown",
                  "recognition_status": "partial",
                  "warning": "箭头或权值没有在时限内识别，请手动选择",
                  "no_auto_draw": True}
    # The selected polygon, graph id, vertices and edges remain exclusively
    # user-owned. The server never generates a path or topology in this route.
    result.update({"request_id": request_id, "source_sha256": source_sha,
                   "server_elapsed_seconds": round(time.monotonic()-started, 3)})
    return jsonify(result)


@app.route("/graph/confirm", methods=["POST"])
def confirm_graph_document():
    from graph_confirmation import ConfirmationError, confirmation_owner, confirm_document
    import sqlite3
    try:
        result = confirm_document(confirmation_owner(), request.get_json(silent=True))
    except ConfirmationError as exc:
        return jsonify({"error": exc.message, "code": exc.code, "issues": exc.issues}), exc.status
    except (sqlite3.Error, OSError):
        return jsonify({"error": "题目确认暂时无法保存，请稍后再试。", "code": "confirmation_unavailable"}), 503
    response = jsonify(result)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/graph/describe", methods=["POST"])
def describe_confirmed_graph_document():
    """Optional appearance wording only; never changes confirmed math data."""
    from graph_confirmation import (ConfirmationError, confirmation_owner,
                                    resolve_confirmed_context, validate_document,
                                    document_digest)
    from graph_description import describe_confirmed_drawing
    import sqlite3
    if request.content_length is not None and request.content_length > 500_000:
        return jsonify({"error": "图形描述数据过大", "code": "description_too_large"}), 413
    if not _check_rate_limit(_get_client_ip(), "graph_describe"):
        return jsonify({"error": "图形描述请求过于频繁", "code": "rate_limited"}), 429
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "缺少已确认的图形", "code": "invalid_document"}), 400
    try:
        owner = confirmation_owner()
        context = resolve_confirmed_context(owner, payload.get("semantic_context"))
        if context is None:
            raise ConfirmationError("confirmation_required", "请先确认图形结构。", status=409)
        drawing = payload.get("drawing_document")
        semantic, _ = validate_document(drawing)
        if document_digest(semantic) != context["document_sha256"]:
            raise ConfirmationError("confirmation_changed", "图形已修改，请重新确认。", status=409)
    except ConfirmationError as exc:
        return jsonify({"error": exc.message, "code": exc.code, "issues": exc.issues}), exc.status
    except (sqlite3.Error, OSError, ValueError, TypeError):
        return jsonify({"error": "已确认图形无法核验", "code": "confirmation_unavailable"}), 503
    try:
        answer = describe_confirmed_drawing(drawing, language=request_language(request))
    except Exception as exc:
        print(f"图形外观描述未完成：{type(exc).__name__}")
        answer = {"status": "unavailable", "descriptions": {}}
    response = jsonify(answer)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/chat", methods=["POST"])
def chat():
    payload = request.get_json(silent=True)
    if (_env_bool("DMATE_CHAT_STREAMING", True)
            and isinstance(payload, dict) and payload.get("stream") is True
            and "text/event-stream" in request.headers.get("Accept", "")):
        from chat_streaming import stream_chat_response
        return stream_chat_response(_chat_response)
    return _chat_response()


def _chat_response(on_delta=None, cancelled=None):
    ip = _get_client_ip()

    if not _check_rate_limit(ip, "chat"):
        return jsonify({
            "error": "当前请求过于频繁，请稍后再试"
        }), 429

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "请求格式不正确，请检查提交内容"
        }), 400

    response_language = request_language(request)
    confirmed_context = None
    confirmed_batch = "semantic_contexts" in data
    if confirmed_batch or data.get("semantic_context") is not None:
        from graph_confirmation import ConfirmationError, confirmation_owner, resolve_confirmed_context
        import sqlite3
        try:
            if confirmed_batch:
                if data.get("semantic_context") is not None:
                    raise ConfirmationError("ambiguous_confirmation_input", "请使用同一批图片发起解题，不要混用单图结构。")
                from graph_confirmation_batch import resolve_confirmed_batch
                confirmed_context = resolve_confirmed_batch(confirmation_owner(), data["semantic_contexts"])
            else:
                confirmed_context = resolve_confirmed_context(confirmation_owner(), data["semantic_context"])
        except ConfirmationError as exc:
            return jsonify({"error": exc.message, "code": exc.code, "issues": exc.issues}), exc.status
        except (sqlite3.Error, OSError):
            return jsonify({"error": "暂时无法核对题目确认状态，请稍后再试。", "code": "confirmation_unavailable"}), 503
        if confirmed_context is not None:
            data = {**data, "semantic_context": confirmed_context}

    messages = data.get("messages")
    request_kind = str(data.get("request_kind", "") or "").strip().lower()
    client_requires_exercise = request_kind == "exercise"
    client_requests_solution = request_kind == "solution"

    if not isinstance(messages, list):
        return jsonify({
            "error": "消息格式不正确，请重新发送"
        }), 400

    if len(messages) > MAX_MESSAGES_PER_REQUEST:
        try:
            # Apply the same bounded, whole-message selection used by the
            # provider layer instead of blindly losing an earlier live rule.
            messages = _trim_messages(messages, confirmed=confirmed_context is not None)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

    cleaned = []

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

        message_limit = message_char_limit(content, confirmed=confirmed_context is not None)
        if len(content) > message_limit:
            return jsonify({
                "error": (
                    "单条消息过长，请控制在 "
                    f"{message_limit} 个字符以内"
                )
            }), 400

        cleaned.append({
            "role": role,
            "content": content
        })

    if not cleaned:
        return jsonify({
            "error": "没有检测到有效消息内容"
        }), 400

    # A single message referring to absent data from "the previous problem"
    # must not invent probabilities/graph edges in an imaginary history.
    if missing_previous_problem(cleaned):
        return jsonify({
            "error": "当前消息提到了上一题的条件，但这次请求中没有该题的完整信息。请把已知条件一并发来，避免根据猜测得到错误答案",
            "missing_question_context": True,
        }), 400

    latest_user_before_reference = next(
        (item for item in reversed(cleaned) if item["role"] == "user"),
        None,
    )
    latest_action_for_exercise = extract_current_request(
        latest_user_before_reference["content"]
        if latest_user_before_reference
        else ""
    )
    normalized_action_for_exercise = normalize_user_request_text(
        latest_action_for_exercise
    )
    exercise_intent = resolve_exercise_request(latest_action_for_exercise, cleaned)
    generic_continuation = is_generic_continuation(latest_action_for_exercise)
    navigation_anchor = re.search(
        r"【当前指向题目】\s*([\s\S]+?)\s*【当前指向题目结束】",
        latest_user_before_reference["content"] if latest_user_before_reference else "",
    )
    resolved_exercise_navigation = bool(
        exercise_intent["is_exercise"] and not exercise_intent["explicit"]
        and not client_requires_exercise and navigation_anchor
        and navigation_anchor.group(1).strip()
    )

    # 同知识点出题的参照题由前端显式提交。只接收题干，分类由后端重新计算。
    reference = data.get("exercise_reference")
    if generic_continuation and not exercise_intent["is_exercise"] and reference is None:
        # Old clients classified every "another one" as an exercise. The
        # preceding live task, rather than that stale hint, establishes intent.
        client_requires_exercise = False
    reference_teaching = None
    is_wrongbook_retest = False
    original_retest_difficulty = ""
    if reference is not None:
        if (not client_requires_exercise or not isinstance(reference, dict)
                or not isinstance(reference.get("question"), str)
                or not reference["question"].strip()
                or len(reference["question"]) > MAX_MESSAGE_CHARS):
            return jsonify({"error": "练习参照题格式不正确，请重新选择题目"}), 400
        reference_text = reference["question"].strip()
        reference_teaching = analyze_question(reference_text)
        # 仅当确实来自错题本复测时才继承难度；普通同考点出题不受影响。
        is_wrongbook_retest = reference.get("retest") is True
        if is_wrongbook_retest:
            saved_level = reference.get("difficulty")
            inferred_level = (reference_teaching or {}).get("difficulty")
            original_retest_difficulty = (
                saved_level if saved_level in ("简单", "中等", "困难")
                else inferred_level if inferred_level in ("简单", "中等", "困难")
                else "中等"
            )
        # 错题复测由客户端携带保存的“全部核心考点”；不从原题的
        # focus_points (通常只有前两项) 反推，避免遗漏其它知识点。
        core_points = reference.get("core_points")
        if isinstance(core_points, list) and isinstance(reference_teaching, dict):
            filtered = list(dict.fromkeys(
                point.strip() for point in core_points
                if isinstance(point, str) and 0 < len(point.strip()) <= 40
            ))[:4]
            if filtered:
                reference_teaching["retest_core_points"] = filtered
        # 无论客户端是否已打包锚点，后端都统一为一份参照题和一个当前动作。
        latest_user = next((item for item in reversed(cleaned) if item["role"] == "user"), None)
        if latest_user is None:
            return jsonify({"error": "缺少本次出题请求"}), 400
        latest_action = extract_current_request(latest_user["content"])
        content = ("【当前指向题目】\n" + reference_text + "\n【当前指向题目结束】\n"
                   "【本轮唯一需要执行的用户请求】\n" + latest_action + "\n【本轮请求结束】")
        if len(content) > message_char_limit(content):
            return jsonify({"error": "参照题和出题要求过长，请精简后重试"}), 400
        cleaned = [({"role": "user", "content": content} if item is latest_user else item)
                   for item in cleaned]

    # A stale client-side label cannot override an explicit answer request,
    # negation or discussion of the generation feature. Preserve any supplied
    # question anchor, but let the current instruction determine its action.
    if exercise_intent["blocked"]:
        client_requires_exercise = False

    teaching = analyze_messages(cleaned)
    if resolved_exercise_navigation:
        # The browser has located an existing next question. Its bare 下一题
        # is navigation, while an explicit request_kind=exercise still allows
        # continuing the practice sequence when no next question exists.
        teaching = analyze_question(navigation_anchor.group(1))
        teaching["mode"] = "hint"
        teaching["mode_label"] = "提示引导"
    # 完整解析只在本轮用户明确请求时开启；不能通过请求参数
    # 绕过学生“不要给答案”的明确指令。
    current_instruction = extract_current_request(
        next((item["content"] for item in reversed(cleaned)
              if item["role"] == "user"), "")
    )
    # Separate the two independent user intents: disclose the final answer,
    # and show a worked solution. Negating one must NOT negate the other.
    # In particular “给答案但不要解析” still requires the answer, while
    # “出题后我来答，你再批改” must not reveal the answer immediately.
    output_intent = _parse_requested_outputs(current_instruction)
    explicit_solution = output_intent["answer"]
    explicit_explanation = output_intent["explanation"]
    # max 已停用。用户明确要求 max 时立即如实告知，不悄悄用 high 冒充。
    # 本轮询问以前是否使用 max、或者明确说“不要用 max”，不在此列。
    if _requested_reasoning_effort(current_instruction) == "max":
        return jsonify({
            "reply": localized(
                "DMate 当前不支持 max 思考强度"
                "中等和困难题的解答统一使用 high"
                "请不指定 max，直接提出题目或要求完整解析",
                "DMate does not currently support max reasoning effort. Medium and hard questions use high. "
                "Please submit your question or request a full explanation without specifying max.", response_language
            ),
            "unsupported_effort": "max",
        })

    # One current-request decision controls tutoring. The separate output
    # parser is for compound exercise-generation requests below; its broad
    # answer/proof words must not override "check only", hints or quotations.
    # Unresolved phrasing is interpreted by the existing answer-model call,
    # without preloading a saved answer or adding a second classification call.
    solution_mode = (teaching or {}).get("mode") == "full_solution"
    current_user_content = next(
        (item["content"] for item in reversed(cleaned) if item["role"] == "user"), ""
    )
    new_review_question = _extract_explicit_review_question(current_user_content)

    # 仅当本轮确实要求答案、客户端发送的题干与实际请求锚点一致时，
    # 才使用这道生成题之前保存的参考答案；不查其他账号或会话。
    solution_reference_answer = ""
    if solution_mode and not client_requires_exercise and confirmed_context is None and not new_review_question:
        ref = data.get("solution_reference")
        if isinstance(ref, dict):
            q = ref.get("question")
            a = ref.get("answer")
            if (isinstance(q, str) and isinstance(a, str)
                    and 5 <= len(q.strip()) <= MAX_MESSAGE_CHARS
                    and 0 < len(a.strip()) <= MAX_REFERENCE_ANSWER_CHARS
                    and q.strip() in cleaned[-1]["content"]):
                solution_reference_answer = a.strip()
                teaching["solution_reference_answer"] = solution_reference_answer

    # 题目难度优先采用前端明确指向的题目快照，不重新从追问语句
    # 推测难度。只接受已包含在本轮用户消息中的同一题目锚点。
    if not client_requires_exercise:
        question_context = data.get("question_context")
        # An explicitly supplied new proof replaces an old pinned problem;
        # neither its difficulty nor its carried reasoning preference applies.
        if isinstance(question_context, dict) and not new_review_question:
            pinned_question = str(question_context.get("question") or "").strip()
            pinned_difficulty = str(question_context.get("difficulty") or "").strip()
            if (10 <= len(pinned_question) <= MAX_CONFIRMED_MESSAGE_CHARS
                    and pinned_difficulty in ("简单", "中等", "困难")
                    and "【当前指向题目】" in current_user_content
                    and pinned_question in current_user_content):
                # 客户端的题目难度标签可能由旧版分类器生成。
                # 后端重新评估真实题干，不盲目相信旧标签。
                fresh = analyze_question(pinned_question)
                rechecked = (fresh or {}).get("difficulty")
                selected = rechecked if rechecked in ("简单", "中等", "困难") else pinned_difficulty
                teaching = dict(teaching or {})
                teaching["difficulty"] = selected
                if selected != pinned_difficulty:
                    print(f"修正旧题难度：标签={pinned_difficulty}，重新评估={selected}")
                else:
                    print(f"当前题目难度已复核：{selected}")

        explicit_effort = _requested_reasoning_effort(current_instruction)
        client_effort = str(data.get("reasoning_effort_override") or "").lower()
        # 客户端的续用偏好只在它携带了有效题目锚点时接受。
        has_pinned_question = bool(
            not new_review_question and isinstance(question_context, dict)
            and isinstance(question_context.get("question"), str)
            and "【当前指向题目】" in current_user_content
            and question_context["question"].strip() in current_user_content
        )
        selected_effort = ("high" if explicit_effort == "high" else "") or (
            "high" if has_pinned_question and client_effort == "high" else ""
        )
        if selected_effort:
            teaching = dict(teaching or {})
            teaching["reasoning_effort_override"] = selected_effort
            print(f"本轮使用明确指定的 {selected_effort} 思考档位。")

    # 双保险：前端 request_kind 是强信号，但后端仍独立理解自然语言。
    # 因此用户换成“随便来一道 / 整个难题 / 考我一道”等说法时，
    # 即使前端某次没有命中，也不会退回普通聊天模式。
    # Every /chat request needs its current question. Previously this local
    # was initialized ONLY when a client supplied question_context; ordinary
    # requests then hit UnboundLocalError here and returned HTML HTTP 500.
    current_user_content = next(
        (item["content"] for item in reversed(cleaned) if item.get("role") == "user"), ""
    )
    server_detected_exercise = exercise_intent["is_exercise"]
    effective_exercise_request = bool(
        not exercise_intent["blocked"] and not resolved_exercise_navigation and (
            client_requires_exercise
            or (teaching or {}).get("mode") == "exercise"
            or server_detected_exercise
        )
    )
    # An uploaded original image is a question to SOLVE, not a request to
    # invent a new practice question. Only the explicit instruction section
    # may authorize generation. Do not classify OCR boilerplate as intent.
    if is_scanned_graph_solution_request(current_user_content):
        effective_exercise_request = False

    # 用户明确要求“出题并给答案/解析”时，必须执行复合任务。
    # 不影响普通出题的隐藏答案和难度校验。
    exercise_solution_requested = bool(
        effective_exercise_request and explicit_solution
    )
    exercise_explanation_requested = bool(
        effective_exercise_request and explicit_explanation
    )

    # Classify an independent exercise from its current topic, but retain the
    # browser's scoped history: it can contain ongoing format requirements and
    # corrections. The current action is still the only action to execute.
    explicit_topic_teaching = None
    if effective_exercise_request and not reference_teaching:
        if normalized_action_for_exercise and not generic_continuation:
            explicit_topic_teaching = analyze_question(normalized_action_for_exercise)

    # 明确难度要求与内部默认难度必须区分。内部默认只用于提示 AI，
    # 不能作为拒绝正常生成题目的硬约束。
    explicit_exercise_difficulty = ""
    if effective_exercise_request:
        teaching = dict(reference_teaching or explicit_topic_teaching or teaching or {})
        requested_difficulty = _requested_exercise_difficulty(
            normalized_action_for_exercise
        )
        # 错题复测：默认继承原错题保存的难度。仅用户在本轮明确下达
        # “改出简单/困难”指令时覆盖；普通出题依旧默认中等。
        # 复测提示中的“与原题相同”属于内部说明，不是一条改难度命令。
        if is_wrongbook_retest and not requested_difficulty:
            requested_difficulty = original_retest_difficulty
        explicit_exercise_difficulty = requested_difficulty
        exercise_target_difficulty = requested_difficulty or "中等"

        teaching["mode"] = "exercise"
        teaching["mode_label"] = "练习出题"
        if reference_teaching and reference_teaching.get("retest_core_points"):
            teaching["retest_core_points"] = reference_teaching["retest_core_points"]
        teaching["question_type"] = teaching.get("question_type") or "出题请求"
        teaching["difficulty"] = exercise_target_difficulty
        teaching["exercise_target_difficulty"] = exercise_target_difficulty
        original_compact_request = re.sub(
            r"\s+", "", str(latest_action_for_exercise or "").strip().lower()
        )
        if normalized_action_for_exercise and normalized_action_for_exercise != original_compact_request:
            teaching["normalized_exercise_request"] = normalized_action_for_exercise

    # 出题只需要“设计一道符合目标难度的题”，不需要用与解困难题相同的 max 推理。
    # 目标难度仍由 exercise_target_difficulty 严格写进教学提示；模型思考强度
    # 与题目难度分开。生成练习先快速设计并通过本地检查，不做无正文的长推理。
    # 真正解题时中等/困难统一采用 high。
    ai_teaching = dict(teaching or {})
    ai_teaching["response_language"] = response_language
    if effective_exercise_request:
        target_for_generation = ai_teaching.get("exercise_target_difficulty") or "中等"
        # 题目生成与题目解答分开控制思考强度：
        # 练习生成优先非思考，质量纠偏也优先重新设计具体题目，
        # 避免困难题在 high 模式下长时间推理但最终正文为空。
        # 真正解题时中等/困难均为 high。
        ai_teaching["generation_reasoning_effort"] = "none"

    # The current reviewed picture carries the same semantic edge instances
    # used for rendering. Never recover them by lowercasing/parsing prose or
    # reuse the preceding picture after navigating to a different question.
    semantic_math = {"status": "not_requested", "tool_audit": []}
    if confirmed_context is not None and effective_exercise_request:
        return jsonify({"error": "请从已确认的题目提出解题或讲解请求；生成新练习时不要沿用图片确认。",
                        "code": "confirmed_question_action_mismatch"}), 400
    if data.get("semantic_context") is not None and not effective_exercise_request:
        from graph_semantic_solver import semantic_solver_context
        try:
            semantic_math = semantic_solver_context(data["semantic_context"], current_user_content)
        except (ValueError, TypeError, KeyError, ImportError) as exc:
            semantic_math = {"status": "unavailable", "error_kind": type(exc).__name__, "tool_audit": []}
        if confirmed_context is not None:
            if semantic_math.get("status") != "bound":
                return jsonify({"error": "当前请求与已确认题目不一致，请从对应图片重新发起解题。",
                                "code": "confirmed_question_mismatch"}), 409
            semantic_math.update(user_confirmed=True,
                document_sha256=confirmed_context["document_sha256"],
                confirmation_revision=confirmed_context["revision"])
            if confirmed_batch:
                semantic_math["confirmed_image_count"] = len(confirmed_context["confirmed_sources"])
            from graph_semantic_solver import confirmed_matrix_calculations
            semantic_math = confirmed_matrix_calculations(semantic_math, current_user_content)
        ai_teaching = dict(ai_teaching or {})
        ai_teaching["semantic_math"] = semantic_math

    # A draft must not expose hidden exercise answers or bypass a whole-answer
    # graph/count/logic check. The final payload still follows every old guard.
    latest_preview_question = next((m["content"] for m in reversed(cleaned)
                                    if m.get("role") == "user"), "")
    from math_answer_guard import separate_selection_value, _letter_arrangement_value
    graph_bound_preview = re.search(
        r"【(?:图形|有向边|单图|同构)|(?:边连接关系|边集合|边集|边包括|边为|边)\s*(?:为|包括)?\s*[：:]",
        latest_preview_question,
    )
    preview_allowed = bool(on_delta is not None and not effective_exercise_request
        and confirmed_context is None and data.get("semantic_context") is None
        and not solution_reference_answer and not graph_bound_preview
        and verify_exact_question(latest_preview_question) is None
        and separate_selection_value(latest_preview_question) is None
        and _letter_arrangement_value(latest_preview_question) is None)

    def invoke_chat_ai(messages, **options):
        if cancelled is not None:
            from chat_streaming import ChatStreamCancelled
            if cancelled():
                raise ChatStreamCancelled()
            options["cancelled"] = cancelled
        if preview_allowed:
            options["on_delta"] = on_delta
        result = ask_ai(messages, **options)
        if cancelled is not None and cancelled():
            raise ChatStreamCancelled()
        return result

    # 网络层零自动重试 + 质量层最多一次重生成：避免一次出题叠加
    # 3 次 HTTP 重试、app 兜底、格式修补、难度纠偏导致几十秒到数分钟等待。
    # 普通聊天继续使用原来的网络重试行为。
    try:
        if effective_exercise_request:
            result = invoke_chat_ai(cleaned, retries=0, teaching_context=ai_teaching)
        else:
            # 普通聊天完全沿用此前的调用签名与重试逻辑。
            result = invoke_chat_ai(cleaned, teaching_context=ai_teaching)
    except Exception as exc:
        print(f"/chat AI 首次请求异常：{repr(exc)}")
        if not effective_exercise_request:
            return jsonify({"error": "AI 服务暂时出现异常，请稍后重试"}), 500
        result = {"ok": False, "error": "AI 服务暂时出现异常"}

    if not isinstance(result, dict):
        print("AI 返回格式异常：", type(result).__name__)
        result = {"ok": False, "error": "AI 服务返回格式异常"}

    # 若首次网络请求失败或推理用完预算没有正文，也进入同一个二次候选，
    # 而不是先调用若干次兜底后再单独做纠偏。
    if effective_exercise_request and (not result.get("ok") or not str(result.get("reply") or "").strip()):
        error_message = str(result.get("error") or "模型未返回正文")
        print("练习首次生成失败，使用唯一一次轻量补救：", error_message)
        fallback_context = dict(ai_teaching)
        fallback_context["generation_reasoning_effort"] = "none"  # 只降低思考耗时，不降低出题目标
        fallback_context["exercise_target_difficulty"] = teaching["exercise_target_difficulty"]
        try:
            result = invoke_chat_ai(cleaned[-1:], retries=0, teaching_context=fallback_context)
        except Exception as fallback_exc:
            print("练习轻量补救失败：", repr(fallback_exc))
            result = {"ok": False, "error": "AI 服务暂时出现异常"}
        if not isinstance(result, dict):
            result = {"ok": False, "error": "AI 服务返回格式异常"}
        # 无论补救是否成功，不再发起第三次请求。
        generation_retry_used = True
    else:
        generation_retry_used = False

    if not result.get("ok"):
        if solution_mode and solution_reference_answer and not effective_exercise_request:
            # 失败时仍可展示出题时保存的最终答案，清楚说明缺少独立推导。
            # 不声称有完整解析，也不静默伪造证明。
            return jsonify({
                "reply": (
                    localized("本次完整解析没有成功生成。\n\n"
                              "**出题时保存的参考答案（尚未独立复核）：**\n\n",
                              "The full explanation could not be generated.\n\n"
                              "**Reference answer saved with the exercise (not independently verified):**\n\n",
                              response_language)
                    + solution_reference_answer
                    + localized("\n\n请稍后重试“给出答案和解析”以获取推导过程",
                                "\n\nPlease request the answer and explanation again to obtain the derivation.",
                                response_language)
                ),
                "solution_partial": True,
                "teaching": {k: v for k, v in teaching.items() if k != "solution_reference_answer"},
            })
        return jsonify({"error": result.get("error") or "这次没有生成有效题目，请重试"}), 503

    if confirmed_context is not None:
        # An edit/confirmation made while DeepSeek was working invalidates the
        # old reply as well as the next request; it cannot appear as the answer
        # for the newly edited graph.
        try:
            if confirmed_batch:
                resolve_confirmed_batch(confirmation_owner(), data["semantic_contexts"])
            else:
                resolve_confirmed_context(confirmation_owner(), confirmed_context)
        except ConfirmationError as exc:
            return jsonify({"error": exc.message, "code": exc.code}), exc.status
        except (sqlite3.Error, OSError):
            return jsonify({"error": "暂时无法核对题目确认状态，请稍后再试。", "code": "confirmation_unavailable"}), 503

    if result.get("ok") is True:
        reply = result.get("reply", "")
        # Use deterministic connectivity and edge counts when the user gives
        # a COMPLETE set of labeled graphs. Never let the final tree selection
        # disagree with the explicit graph structure.
        if not effective_exercise_request and cleaned and confirmed_context is None:
            latest_graph_text = next(
                (m["content"] for m in reversed(cleaned) if m.get("role") == "user"), ""
            )
            graph_isomorphism_answer = answer_graph_isomorphism(latest_graph_text, language=response_language)
            if graph_isomorphism_answer:
                reply = graph_isomorphism_answer
            else:
                derived_tree_answer = summarize_tree_question(latest_graph_text, language=response_language)
                if derived_tree_answer:
                    reply = localized("依据题目列出的顶点与边集逐图计算：\n\n", "Calculated from the vertices and edges listed for each graph:\n\n", response_language) + derived_tree_answer

        if not effective_exercise_request and cleaned and isinstance(reply, str):
            latest_math_request = next(
                (m["content"] for m in reversed(cleaned) if m.get("role") == "user"), ""
            )
            # Explicit final-answer requests: verify an exact count against a
            # closed-form combinatorial formula before showing it to the user.
            reply = audit_explicit_count_answer(latest_math_request, reply, language=response_language)
            # For exactly verified finite/logic exercises, use independent
            # semantics instead of the LLM's possibly unrelated subquestions
            # or contradictory final counting. Unrecognized questions abstain.
            mathematically_verified = verify_exact_question(latest_math_request, reply, language=response_language)
            if mathematically_verified is not None:
                reply = mathematically_verified
            # Stanford's six-tree university image was flagged as unresolved,
            # yet the model invented a different two-degree-three tree exercise.
            # Graph-dependent answers must fail closed at the response boundary,
            # regardless of what the model confidently claims.
            protected_reply = (None if confirmed_context is not None else
                               protect_uncertain_graph_answer(latest_math_request, reply, language=response_language))
            if protected_reply is not None:
                reply = protected_reply

        # This final safety boundary MUST ALSO run for solve requests that
        # the teaching/exercise classifier mislabels. Previously the whole
        # guard was accidentally inside "if not effective_exercise_request".
        if cleaned and isinstance(reply, str) and confirmed_context is None:
            original_image_request = next(
                (m["content"] for m in reversed(cleaned) if m.get("role") == "user"), ""
            )
            final_graph_guard = protect_uncertain_graph_answer(original_image_request, reply, language=response_language)
            if final_graph_guard is not None:
                reply = final_graph_guard
            else:
                # This solves the *same original verified graph* by exact finite
                # algorithms. It never uses an unresolved image or rewrites a
                # mathematical task into an unrelated exercise.
                verified_graph_result = (None if data.get("semantic_context") is not None
                                         else solve_certified_graph(original_image_request, reply, language=response_language))
                if verified_graph_result is not None:
                    reply = verified_graph_result

        if not isinstance(reply, str) or not reply.strip():
            return jsonify({
                "error": "AI 服务没有生成有效回答，请重新发送"
            }), 502

        generated_answer = ""
        generated_teaching = None

        latest_user_text = ""
        for item in reversed(cleaned):
            if item.get("role") == "user":
                latest_user_text = item.get("content", "")
                break

        # Use the same decision as generation/streaming above, rather than
        # classifying the wrapped reference question a second time.
        is_exercise_request = effective_exercise_request
        if is_scanned_graph_solution_request(latest_user_text):
            is_exercise_request = False

        generated_question = ""

        if is_exercise_request:
            # 一份候选题只能通过统一的校验后登记：
            # 有真实可作答的题干、参照知识点相符、独立出题未偏离显式学科。
            # 两次候选共用这套验证，避免错误提示/偏题内容绕过检查。
            requested_category = str(
                (explicit_topic_teaching or {}).get("category") or ""
            ).strip()
            requested_points = set(
                str(item).strip() for item in
                (explicit_topic_teaching or {}).get("knowledge_points", [])
                if str(item).strip()
            )
            is_narrow_topic = bool(
                requested_points
                and requested_category not in ("", "待识别")
                and not re.fullmatch(
                    r"(?:出|来|给|考).{0,10}(?:离散数学|数论|图论|集合|逻辑|关系|函数|计数|递推|代数)(?:题|练习|题目)?",
                    normalized_action_for_exercise or "",
                )
            )
            # 广泛的“图论/数论”请求不要求命中某个具体前置知识点；
            # 用户明确说了“邻接矩阵/同构/中国剩余定理”等才校验具体考点。
            explicit_topic_terms = (
                "邻接矩阵", "图同构", "中国剩余定理", "模逆", "前束范式",
                "真值表", "欧拉", "哈密顿", "最短路", "最小生成树",
                "关系矩阵", "关系的幂", "传递闭包", "二部图", "拓扑排序",
                "生成函数", "鸽巢", "容斥", "数学归纳", "费马小定理",
                "同余方程", "递推", "群同态", "置换", "函数复合",
            )
            is_narrow_topic = is_narrow_topic and any(
                word in (normalized_action_for_exercise or "")
                for word in explicit_topic_terms
            )
            if requested_points and re.search(
                r"\b(?:adjacency matr(?:ix|ices)|graph isomorphism|chinese remainder|modular inverse|prenex|"
                r"truth tables?|euler(?:ian)?|hamilton(?:ian)?|shortest paths?|minimum spanning trees?|"
                r"relation matr(?:ix|ices)|transitive closure|bipartite|topological sort|generating functions?|"
                r"pigeonhole|inclusion[- ]exclusion|mathematical induction|fermat|linear congruences?|"
                r"recurrences?|group homomorphism|permutations?|function composition)\b",
                normalized_action_for_exercise or "", re.I,
            ):
                is_narrow_topic = True

            def evaluate(candidate_reply, candidate_catalog=None):
                if not isinstance(candidate_reply, str):
                    return None, "AI 没有返回题目文本"
                visible, hidden_answer = _split_exercise_answer(candidate_reply)
                question_text = _extract_generated_question(visible)
                if not question_text:
                    return None, "AI 返回的不是可作答的数学题"
                cleaned_answer = _clean_answer_only(hidden_answer)
                if not _exercise_answer_valid(cleaned_answer):
                    return None, "生成题目没有有效的隐藏答案"
                if not _exercise_answer_simple_consistency(question_text, cleaned_answer):
                    return None, "题目与隐藏答案不一致"
                try:
                    info = analyze_question(question_text)
                except Exception as analyze_exc:
                    print("出题分析异常：", repr(analyze_exc))
                    return None, "题目分析失败"
                if not isinstance(info, dict):
                    return None, "题目分类结果无效"
                if reference_teaching:
                    matches, reason = _exercise_reference_matches(reference_teaching, info)
                    if not matches:
                        return None, reason
                if requested_category not in ("", "待识别"):
                    generated_category = str(info.get("category") or "").strip()
                    actual_categories = {generated_category, *(info.get("related_categories") or [])}
                    if requested_category not in actual_categories and generated_category not in ("", "待识别"):
                        return None, "生成题偏离指定学科"
                    if is_narrow_topic and generated_category in ("", "待识别"):
                        return None, "生成题未能确认指定知识点"
                    if is_narrow_topic and requested_category in actual_categories:
                        generated_points = set(
                            str(point).strip() for point in
                            (info.get("focus_points") or []) + (info.get("knowledge_points") or [])
                            if str(point).strip()
                        )
                        if generated_points and requested_points.isdisjoint(generated_points):
                            return None, "生成题偏离指定知识点"
                if not _exercise_problem_complete(question_text, cleaned_answer):
                    return None, "生成的题目条件不完整或隐藏答案缺少小问结果"
                return {
                    "reply": candidate_reply,
                    "question": question_text,
                    "answer": cleaned_answer,
                    "teaching": info,
                    "catalog_graph": candidate_catalog,
                }, ""

            first_candidate, first_error = evaluate(reply, result.get("catalog_graph"))
            chosen_candidate = first_candidate
            target_difficulty = teaching.get("exercise_target_difficulty") or "中等"
            rank = {"简单": 0, "中等": 1, "困难": 2}

            first_level = (first_candidate or {}).get("teaching", {}).get("difficulty")
            # 纠偏与修补共用唯一的第二次生成机会。
            needs_retry = not first_candidate or (
                # 仅严格指定难度或错题复测在首次有效题偏档时再试一次。
                # 普通“随便出一道题”有完整题与答案即可返回，避免
                # 一个主观难度标签让生成耗时翻倍。
                (is_wrongbook_retest or bool(explicit_exercise_difficulty))
                and first_level in rank
                and target_difficulty in rank
                and first_level != target_difficulty
            )
            if needs_retry and not generation_retry_used:
                reason = first_error or (
                    f"首次候选难度估计为{first_level}，而目标为{target_difficulty}"
                )
                print("练习生成进行一次质量纠偏：", reason)
                retry_messages = list(cleaned[-1:])
                # 不要复用大段聊天历史；有参照题时保留前面准备好的带参照请求。
                # 纠偏仍是最多第二次模型请求。只有困难题使用新的定向纠偏：
                # 不升级 high 思考，以避免消耗几十秒后仍没有可用正文。
                if target_difficulty == "困难" and first_candidate:
                    retry_content = (
                        f"前次候选没有通过难度检查：{reason}。"
                        "请保留我要求的学科、知识点和参照题核心考点，"
                        "重新设计一题真正的困难题：要求非平凡的结构证明、"
                        "分类讨论、极值分析、受约束计数或构造中的至少一种，"
                        "并让至少两个步骤实质相互依赖。"
                        "单小问题目本身也必须有真实的多阶段推理深度。"
                        "不要只是加大数字、添加无关小问或改变难度标签。"
                        "检查全部题目条件、可解性和隐藏答案准确性，不输出检查过程。"
                        "严格只输出【题目】题干及[[WRONGBOOK_ANSWER]]答案[[/WRONGBOOK_ANSWER]]。"
                    )
                else:
                    # 简单/中等以及首次无效的兜底提示保持原来的行为。
                    retry_content = (
                        f"上一次生成没有通过题目检查：{reason}。"
                        f"请重新设计一题符合{target_difficulty}难度的离散数学题。"
                        "必须保持用户指定的学科/知识点及参照题的核心考点。"
                        "困难题要有非平凡的结构分析或计数/证明，"
                        "中等题应有紧密相关的两到三步推理，简单题只需基础操作。"
                        "请先在内部自行验证题目可解、条件完整、答案一致，不展示自检。"
                        "严格只输出【题目】题干及[[WRONGBOOK_ANSWER]]答案[[/WRONGBOOK_ANSWER]]。"
                    )
                if response_language == "en":
                    retry_content = retry_content.replace("【题目】", "[Question]")
                    retry_content += "\nWrite the new question and hidden answer in English. Preserve the exact hidden-answer markers."
                retry_messages.append({"role": "user", "content": retry_content})
                retry_context = dict(ai_teaching)
                retry_context["generation_reasoning_effort"] = "none"
                retry_context["exercise_target_difficulty"] = target_difficulty
                try:
                    retry_result = invoke_chat_ai(
                        retry_messages,
                        retries=0,
                        teaching_context=retry_context,
                    )
                except Exception as retry_exc:
                    print("练习纠偏失败：", repr(retry_exc))
                    retry_result = None
                if isinstance(retry_result, dict) and retry_result.get("ok") is True:
                    second_candidate, second_error = evaluate(
                        retry_result.get("reply"), retry_result.get("catalog_graph"))
                    if second_candidate:
                        second_level = second_candidate["teaching"].get("difficulty")
                        if chosen_candidate is None:
                            chosen_candidate = second_candidate
                        elif second_level in rank and first_level in rank:
                            if abs(rank[second_level] - rank[target_difficulty]) < abs(rank[first_level] - rank[target_difficulty]):
                                chosen_candidate = second_candidate
                    else:
                        print("第二次练习未通过校验：", second_error)

            if chosen_candidate is None:
                # 不把拒绝出题、服务故障文案或跨学科内容登记为真实练习。
                return jsonify({
                    "error": (first_error + "请重新出题") if first_error else "这次没有生成有效题目，请重新出题",
                    "teaching": teaching,
                }), 502

            chosen_level = chosen_candidate["teaching"].get("difficulty")
            # 本地分类器的难度是估计值，不是数学正确性证明。候选已通过
            # 题干完整性、隐藏答案和参照考点校验时，不应仅因标签偏差
            # 就丢弃有效题目。保留实际标签，同时向客户端回报差异。
            if chosen_level != target_difficulty:
                print(f"练习有效但难度估计存在偏差：目标={target_difficulty}，实际={chosen_level}")
                generation_note = (
                    localized(f"目标难度为{target_difficulty}，本次题目被估计为{chosen_level or '未确定'}；"
                              "题目已保留，请按实际难度核对",
                              f"The requested difficulty was {difficulty_label(target_difficulty, 'en')}; "
                              f"this exercise was estimated as {difficulty_label(chosen_level or '未确定', 'en')}. "
                              "The exercise has been kept; please review its actual difficulty.",
                              response_language)
                )
            else:
                generation_note = ""

            reply = chosen_candidate["reply"]
            generated_question = chosen_candidate["question"]
            generated_answer = chosen_candidate["answer"]
            generated_teaching = chosen_candidate["teaching"]
            generated_catalog_graph = chosen_candidate["catalog_graph"]
            generated_solution_text = generated_answer
            actual_difficulty = generated_teaching.get("difficulty")
            # 题干和参照知识点校验通过后即可展示；难度评级如实返回。
            reply = localized("【题目】\n\n", "[Question]\n\n", response_language) + generated_question
            if exercise_solution_requested:
                # The generation model supplies a private *final* answer, not a
                # proof. For an explicit solution request, expose the checked
                # answer; request a separate proof only when requested.
                answer_section = localized("【答案】\n\n", "[Answer]\n\n", response_language) + generated_answer
                if exercise_explanation_requested:
                    explain_context = dict(generated_teaching or {})
                    explain_context["mode"] = "full_solution"
                    explain_context["mode_label"] = "完整解析"
                    explain_context["difficulty"] = actual_difficulty or "中等"
                    explain_context["response_language"] = response_language
                    try:
                        explained = invoke_chat_ai([{"role":"user", "content":(
                            "请独立求解下面的离散数学题，必须给出完整推导、最终答案，"
                            "核对每个结果。若参考答案有误请纠正。\n"
                            "【题目】\n" + generated_question +
                            "\n【待核对参考答案】\n" + generated_answer
                        )}], retries=0, teaching_context=explain_context)
                    except Exception as explain_exc:
                        print("综合出题解析降级：", type(explain_exc).__name__)
                        explained = {}
                    explanation_text = str(explained.get("reply") or "").strip() if isinstance(explained, dict) else ""
                    explanation_text = _EXERCISE_ANSWER_PATTERN.sub("", explanation_text).strip()
                    if (isinstance(explained, dict) and explained.get("ok") and explanation_text
                            and not re.search(r"MATHPROTECTTOKEN\d+ENDTOKEN|DMATE_MATH_\d+_END", explanation_text, re.I)):
                        answer_section += localized("\n\n【解析】\n\n", "\n\n[Explanation]\n\n", response_language) + explanation_text
                        generated_solution_text += "\n\n" + explanation_text
                        # The proof response reviews the final question and its
                        # actual method. Do not reuse the generation response's
                        # classification after adding a different explanation.
                        generated_catalog_graph = explained.get("catalog_graph")
                    else:
                        answer_section += localized("\n\n解析暂时未能生成，已先保留出题时的参考答案",
                            "\n\nThe explanation is unavailable. The reference answer saved with the exercise is shown above.", response_language)
                reply += "\n\n" + answer_section
            # Finish the exact question/answer classification before deriving
            # any visible topic list from it. The footer is not solution data.
            generated_teaching = enrich_question_graph(
                generated_teaching, generated_question, generated_solution_text
            )
            generated_teaching = apply_catalog_answer(
                generated_teaching, generated_catalog_graph, generated_question, generated_solution_text
            ) or generated_teaching
            if output_intent.get("knowledge"):
                # Use freshly analyzed *generated question* metadata, rather
                # than the instruction's topic list or stale previous question.
                knowledge_points = list(dict.fromkeys(
                    str(item).strip() for item in (
                        (generated_teaching or {}).get("knowledge_points") or []
                    ) + (
                        (generated_teaching or {}).get("related_knowledge_points") or []
                    ) + (
                        (generated_teaching or {}).get("focus_points") or []
                    ) if isinstance(item, str) and item.strip()
                ))[:68]
                if knowledge_points:
                    reply += localized("\n\n【涉及知识点】\n\n", "\n\n[Topics]\n\n", response_language) + localized("、", "; ", response_language).join(topic_label(point, response_language) for point in knowledge_points)
                else:
                    category = str((generated_teaching or {}).get("category") or "").strip()
                    if category and category != "待识别":
                        reply += localized("\n\n【涉及知识点】\n\n", "\n\n[Topics]\n\n", response_language) + topic_label(category, response_language)
            # A newly generated exercise is presented as a question, never as
            # automatic hints. Later, separate requests for help still use the
            # normal hint tutoring flow. Answers/explanations explicitly asked
            # for in this same turn remain supported.

        if not generated_question and not effective_exercise_request:
            # Reuse the exact source selected by analyze_messages, including
            # navigation to an earlier question. Only the final guarded reply
            # may provide solution evidence; drafts and failed replies cannot.
            graph = teaching.get("question_graph") if isinstance(teaching, dict) else None
            sources = graph.get("sources") if isinstance(graph, dict) else None
            graph_question = sources.get("question") if isinstance(sources, dict) else None
            if isinstance(graph_question, str) and graph_question.strip():
                teaching = enrich_question_graph(teaching, graph_question, reply)
                teaching = apply_catalog_answer(
                    teaching, result.get("catalog_graph"), graph_question, reply
                ) or teaching

        response = {
            "reply": reply,
            "teaching": {k: v for k, v in teaching.items() if k != "solution_reference_answer"},
            "generated_exercise": bool(is_exercise_request and generated_question)
        }
        if data.get("semantic_context") is not None:
            response["diagnostics"] = {"semantic_math": {
                "status": semantic_math.get("status"),
                "tool_audit": semantic_math.get("tool_audit", []),
                "image_accuracy_certified": False,
                **({"user_confirmed": True, "document_sha256": confirmed_context["document_sha256"],
                    "revision": confirmed_context["revision"]} if confirmed_context is not None else {}),
            }}

        if generated_teaching:
            response["generated_teaching"] = generated_teaching

        if is_exercise_request and generation_note:
            response["exercise_generation_notice"] = generation_note

        if generated_question:
            response["generated_question"] = generated_question

        if generated_answer:
            response["generated_answer"] = generated_answer

        return jsonify(response)

    error = result.get(
        "error",
        "AI 服务暂时不可用，请稍后重试"
    )

    return jsonify({
        "error": error,
        "teaching": teaching
    }), 503


@app.route("/analyze-questions", methods=["POST"])
def analyze_questions_batch():
    """Classify locally, with an explicit bounded review against the catalog."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "题目列表格式不正确"}), 400
    items = data.get("questions")

    if not isinstance(items, list):
        return jsonify({
            "error": "题目列表格式不正确"
        }), 400

    review_requested = data.get("semantic_fallback") is True
    remote_allowed = not review_requested or _check_rate_limit(_get_client_ip(), "analyze_questions")

    results = []
    fallback_entries = []

    for index, item in enumerate(items[:80]):
        if isinstance(item, dict):
            key = str(item.get("key", ""))
            text = str(item.get("text", "")).strip()
            solution = item.get("solution")
        else:
            key = ""
            text = str(item or "").strip()
            solution = None

        # Legacy-history repair may include this question's stored answer.
        # Treat other JSON types as absent and keep the same per-item bounds
        # as the question text; no extra inference request is involved.
        solution = solution[:MAX_MESSAGE_CHARS] if isinstance(solution, str) else ""

        if not text:
            results.append({
                "key": key,
                "teaching": None
            })
            continue

        try:
            teaching = analyze_question(
                text[:MAX_MESSAGE_CHARS]
            )
            if solution:
                teaching = enrich_question_graph(teaching, text[:MAX_MESSAGE_CHARS], solution)
        except Exception as exc:
            print("历史题目知识识别失败：", repr(exc))
            teaching = None

        results.append({
            "key": key,
            "teaching": teaching
        })
        if teaching is not None:
            # Caller keys can be missing or repeated. Opaque row identities
            # keep one source's review from being attached to another result.
            fallback_entries.append((str(index), text[:MAX_MESSAGE_CHARS], solution, teaching))

    # Reviews run only on this explicit background endpoint. /chat never waits
    # for an additional inference call, and opening a history list reviews no
    # questions by itself. The classifier may still serve a source-exact cache
    # hit when the remote quota has been reached.
    if review_requested and fallback_entries:
        try:
            refined = classify_catalog_questions(fallback_entries, allow_remote=remote_allowed)
        except Exception as exc:
            print("题目语义归类暂不可用：", type(exc).__name__)
            refined = {}
        refined = refined if isinstance(refined, dict) else {}
        catalog_ids = {node["id"] for node in KNOWLEDGE_GRAPH_DATA.get("nodes", [])}
        for row_id, question, solution, local in fallback_entries:
            better = refined.get(row_id)
            graph = better.get("question_graph") if isinstance(better, dict) else None
            nodes = graph.get("nodes") if isinstance(graph, dict) else None
            edges = graph.get("edges") if isinstance(graph, dict) else None
            valid = (isinstance(graph, dict) and graph.get("version") == 1
                     and graph.get("sources") == {"question": question, "solution": solution}
                     and isinstance(nodes, list) and isinstance(edges, list)
                     and all(isinstance(node, dict) and isinstance(node.get("id"), str)
                             and node["id"] in catalog_ids for node in nodes))
            node_ids = {node["id"] for node in nodes} if valid else set()
            valid = valid and all(isinstance(edge, dict) and isinstance(edge.get("from"), str)
                                  and isinstance(edge.get("to"), str) and edge["from"] in node_ids
                                  and edge["to"] in node_ids for edge in edges)
            if not valid:
                better = local_catalog_classification(local, question, solution,
                    status="invalid" if graph is not None else "unavailable")
            elif not remote_allowed and better.get("classification_status") != "semantic":
                better = local_catalog_classification(local, question, solution, status="rate_limited")
            results[int(row_id)]["teaching"] = better

    return jsonify({
        "results": results
    })


def _numbered_ocr_questions(text):
    """只比较正文的小问，不让图中散落的顶点标签参与题干校验。"""
    matches = list(re.finditer(
        r"(?m)^\s*(?:[（(]\s*(\d{1,2})\s*[）)]|([0-9]{1,2})[.．、])\s*",
        str(text or ""),
    ))
    questions = {}
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        questions[match.group(1) or match.group(2)] = text[match.end():end].strip()
    return questions


def _ocr_math_tokens(text):
    """统一 v3 / v_3 / v_{3} / v₃ 等写法；不更改数字的值。"""
    value = str(text).translate(str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789"))
    value = re.sub(r"([A-Za-z])\s*_\s*\{?\s*(\d+)\s*\}?", r"\1\2", value)
    return re.findall(r"[A-Za-z]\s*\d+|\d+(?:\.\d+)?", value)


def _looks_like_non_question_ocr(text, visual_text):
    """Only reject high-confidence knowledge notes if vision classification is unavailable.

    A math graph without prose is deliberately NOT rejected here.
    We don't use broad rules such as "no question mark" since actual exercises often
    omit interrogatives or consist solely of a graph/matrix.
    """
    source = str(text or "").strip()
    visual = str(visual_text or "").strip()
    if not source or visual:
        return False
    if re.search(r"(?:求解?|计算|证明|试证|解答|作图|画出|写出|列出|判断|确定|求出|选择|填空|回答|思考题|例题|练习题|习题|[?？])", source):
        return False
    note_titles = re.search(
        r"(?:知识点(?:总结|归纳|梳理)|课程(?:简介|大纲)|学习目标|教学目标|"
        r"概念总结|定义与性质|运算表判别|性质汇总|本章小结|课堂笔记)",
        source,
    )
    definition_bullets = sum(bool(re.search(rf"{word}[：:]", source)) for word in (
        "封闭性", "交换律", "结合律", "幂等律", "单位元", "零元", "逆元", "定义", "性质"
    ))
    return bool(note_titles or definition_bullets >= 3)


def _ocr_has_exercise_evidence(text):
    """有明确题目小问时，不让偶发的 Vision 非题分类误杀 OCR 结果。

    只匹配动作+数学对象或者连续小问，不能把普通笔记中的定义误认成题。
    """
    source = str(text or "")
    numbered = len(set(re.findall(r"(?:^|\n)\s*[（(]\s*(\d{1,2})\s*[）)]", source)))
    question_action = bool(re.search(
        r"(?:回答(?:下列|以下)?问题|写出|求出|求|计算|判断|判定|证明|求证|列出|求解|画出)", source
    ))
    math_context = bool(re.search(
        r"(?:图|邻接矩阵|顶点|边|通路|回路|同余|整除|集合|关系|函数|数论|矩阵|欧拉|代数|证明)", source
    ))
    return (numbered >= 2 and question_action) or (question_action and math_context and len(source) >= 18)


def _numbered_ocr_question_blocks(text):
    """Return the preamble and complete numbered-question blocks from an OCR string."""
    source = str(text or "")
    matches = list(re.finditer(
        r"(?m)^\s*(?:[（(]\s*(\d{1,2})\s*[）)]|([0-9]{1,2})[.．、])\s*",
        source,
    ))
    if not matches:
        return source.strip(), {}
    prefix = source[:matches[0].start()].strip()
    blocks = {}
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(source)
        number = match.group(1) or match.group(2)
        blocks[number] = source[match.start():end].strip()
    return prefix, blocks


def _prepare_ocr_review(ocr_text, corrected_text, uncertain_fields=None):
    """Keep useful Vision corrections while restoring any numbered question it omitted."""
    original = _numbered_ocr_questions(ocr_text)
    candidate = _numbered_ocr_questions(corrected_text)
    missing = sorted(set(original) - set(candidate), key=int) if corrected_text else []
    reasons = []
    changes = []

    if missing:
        reasons.append(
            "视觉校正结果缺少第 " + "、".join(missing)
            + " 问，已从原 OCR 补回缺失小问；其余校正仍需对照原图。"
        )
        if candidate:
            original_prefix, original_blocks = _numbered_ocr_question_blocks(ocr_text)
            candidate_prefix, candidate_blocks = _numbered_ocr_question_blocks(corrected_text)
            for number in missing:
                if number in original_blocks:
                    candidate_blocks[number] = original_blocks[number]
            merged_blocks = [
                candidate_blocks[number]
                for number in sorted(candidate_blocks, key=int)
            ]
            prefix = candidate_prefix or original_prefix
            corrected_text = "\n".join(
                part for part in [prefix, *merged_blocks] if part
            ).strip()
        else:
            # If Vision returned no usable numbered-question structure at all,
            # retain the complete OCR result rather than guessing how to merge it.
            corrected_text = ""

    candidate = _numbered_ocr_questions(corrected_text)
    for number in sorted(set(original) & set(candidate), key=int):
        before, after = _ocr_math_tokens(original[number]), _ocr_math_tokens(candidate[number])
        if before != after:
            changes.append({"question": number, "ocr": "、".join(before), "vision": "、".join(after)})
    if changes:
        reasons.append(
            "第 " + "、".join(x["question"] for x in changes)
            + " 问的数字或下标识别不一致，请对照原图。"
        )

    for field in uncertain_fields or []:
        if isinstance(field, str) and field.strip():
            reasons.append(field.strip()[:240])
    return corrected_text or ocr_text, {"required": True, "reasons": reasons, "critical_changes": changes}


def _describe_verified_outline_panels(graphs):
    """Use only strictly closed, pixel-traced hollow-circle panel graphs.

    Temporary v1/v2 IDs are never promoted to original printed vertex names.
    This deliberately does not accept general OpenCV partial candidates.
    """
    if len(graphs) != 6 or any(
        not isinstance(graph, dict) or graph.get("confidence") != "high"
        or graph.get("uncertain_edges") or not graph.get("vertices")
        or graph.get("confirmed_edge_count") != len(graph.get("edges") or [])
        for graph in graphs
    ):
        return ""
    parts = ["【图形像素逐边核验：临时顶点编号，不代表原图标签】"]
    for index, graph in enumerate(graphs, 1):
        verts=graph["vertices"]
        edges=graph["edges"]
        names=[str(v["id"]) for v in verts]
        if len(set(names)) != len(names) or any(
            len(edge)!=2 or edge[0] not in names or edge[1] not in names
            for edge in edges
        ):
            return ""
        positions="、".join(
            "%s(%.3f,%.3f)" % (v["id"],v["x"],v["y"])
            for v in verts
        )
        pairs="、".join(str(a)+"-"+str(b) for a,b in edges)
        parts.append(
            f"图{index}（无向图）：共{len(verts)}个顶点、{len(edges)}条边。"
            f"顶点位置：{positions}。边：{pairs}。"
        )
    return "\n".join(parts)


def _retain_unverified_graph_candidate(failure_text, initial_text):
    """Keep a readable first pass for manual repair without certifying edges.

    The failure marker is retained so the downstream solver must abstain.
    """
    failure = str(failure_text or "").strip()
    first = str(initial_text or "").strip()
    if not first or first in failure:
        return failure
    return (failure + "\n【首次识别的图形候选，尚未经独立核对】\n"
            + first[:2900])


@app.route("/ocr/cancel", methods=["POST"])
def cancel_ocr():
    if not _check_rate_limit(_get_client_ip(), "ocr_cancel"):
        return jsonify({"error": "撤销请求过于频繁，请稍后再试"}), 429
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "撤销请求无效"}), 400
    request_id = _normalize_ocr_request_id(data.get("request_id"))

    if not request_id:
        return jsonify({"error": "撤销请求无效"}), 400

    _mark_ocr_cancelled(request_id)
    return jsonify({"cancelled": True})


@app.route("/ocr", methods=["POST"])
def ocr():
    rejected = _check_draft_owner_header()
    if rejected is not None:
        return rejected
    if request.form.get("workflow") != "auto_graph":
        return _ocr_uncached()
    request_id = _normalize_ocr_request_id(request.form.get("request_id")) or secrets.token_hex(16)
    uploaded = request.files.get("image") or request.files.get("file")
    if uploaded is None:
        return jsonify({"error": "没有检测到图片，请重新上传"}), 400
    raw = uploaded.read(MAX_IMAGE_BYTES + 1)
    if not raw:
        return jsonify({"error": "图片内容为空，请重新上传"}), 400
    if len(raw) > MAX_IMAGE_BYTES:
        return jsonify({"error": "图片过大，请上传不超过 20MB 的图片"}), 413
    sha = hashlib.sha256(raw).hexdigest()
    supplied_sha = request.form.get("source_sha256")
    if supplied_sha and not hmac.compare_digest(supplied_sha, sha):
        return jsonify({"error": "原图内容与图片任务不匹配", "error_code": "task_source_mismatch"}), 409
    from graph_confirmation import ConfirmationError, confirmation_owner, register_recognition
    from ocr_task_registry import OCR_TASKS, OcrTaskCapacity, OcrTaskConflict
    owner = confirmation_owner()
    try:
        receipt = OCR_TASKS.claim(owner, request_id, sha)
    except OcrTaskConflict:
        return jsonify({"error": "图片任务与原图不匹配", "error_code": "task_source_mismatch"}), 409
    except OcrTaskCapacity:
        return jsonify({"error": "当前图片任务较多，请稍后继续", "error_code": "recognition_capacity", "retryable": True}), 429
    except Exception as exc:
        print(f"图片任务记录暂时不可用：{type(exc).__name__}")
        return jsonify({"error": "图片任务暂时无法保存，请稍后继续", "error_code": "ocr_task_store_unavailable", "retryable": True}), 503
    if receipt["status"] == "processing":
        response = jsonify(receipt)
        response.status_code = 202
        response.headers["Cache-Control"] = "no-store"
        response.headers["Retry-After"] = "2"
        return response
    if receipt["status"] != "claimed":
        try:
            register_recognition(owner, request_id, sha)
        except ConfirmationError as exc:
            return jsonify({"error": exc.message, "error_code": exc.code}), exc.status
        response = jsonify(receipt["result"])
        response.status_code = receipt["http_status"]
        response.headers["Cache-Control"] = "no-store"
        return response
    token = receipt["token"]
    if not _check_rate_limit(_get_client_ip(), "ocr"):
        OCR_TASKS.abandon(owner, request_id, token)
        return jsonify({"error": "图片识别请求过于频繁，请稍后再试", "retryable": True}), 429
    try:
        response = make_response(_ocr_uncached(request_id=request_id, raw=raw, admitted_rate=True))
    except Exception as exc:
        print(f"图片识别任务异常：{type(exc).__name__}")
        response = make_response(jsonify({"error": "图片识别未完成，请编辑原图或稍后手动重试",
            "error_code": "ocr_unexpected_failure", "recognition_status": "failed",
            "request_id": request_id, "source_sha256": sha}), 500)
    payload = response.get_json(silent=True)
    if not isinstance(payload, dict):
        payload = {"error": "图片识别响应未完成", "recognition_status": "failed", "request_id": request_id}
    try:
        # Capacity rejection starts no inference and must allow the same upload
        # to enter later; a terminal model failure must never auto-run again.
        if payload.get("error_code") in ("recognition_capacity", "duplicate_active_task"):
            OCR_TASKS.abandon(owner, request_id, token)
            payload["retryable"] = True
            response = make_response(jsonify(payload), response.status_code)
        else:
            OCR_TASKS.finish(owner, request_id, token, payload, response.status_code)
    except Exception as exc:
        print(f"图片识别结果保存失败：{type(exc).__name__}")
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/ocr/status", methods=["GET"])
def ocr_status():
    rejected = _check_draft_owner_header()
    if rejected is not None:
        return rejected
    if not _check_rate_limit(_get_client_ip(), "ocr_status"):
        return jsonify({"error": "图片状态查询过于频繁，请稍后继续", "retryable": True}), 429
    request_id = _normalize_ocr_request_id(request.args.get("request_id"))
    sha = request.args.get("source_sha256", "")
    if not request_id or not re.fullmatch(r"[a-f0-9]{64}", sha):
        return jsonify({"error": "图片任务标识无效"}), 400
    from graph_confirmation import confirmation_owner
    from ocr_task_registry import OCR_TASKS, OcrTaskConflict
    try:
        payload = OCR_TASKS.get(confirmation_owner(), request_id, sha)
    except OcrTaskConflict:
        return jsonify({"error": "图片任务与原图不匹配", "error_code": "task_source_mismatch"}), 409
    except Exception as exc:
        print(f"图片任务查询暂时不可用：{type(exc).__name__}")
        return jsonify({"error": "图片任务暂时无法读取，请稍后继续", "retryable": True}), 503
    response = jsonify(payload)
    response.headers["Cache-Control"] = "no-store"
    if payload["status"] == "processing":
        response.headers["Retry-After"] = "2"
    return response


def _ocr_uncached(*, request_id=None, raw=None, admitted_rate=False):
    started_at = time.monotonic()
    # 普通 OCR 与 Vision 互为兜底。即使 PaddleOCR 暂时不可用，
    # 也允许 Vision 处理“只有图、没有文字”的题目。
    ip = _get_client_ip()

    if not admitted_rate and not _check_rate_limit(ip, "ocr"):
        return jsonify({
            "error": "图片识别请求过于频繁，请稍后再试"
        }), 429

    request_id = request_id or _normalize_ocr_request_id(
        request.form.get("request_id", "")
    ) or secrets.token_hex(16)

    # 如果撤销通知比上传请求更早抵达，直接结束，不启动模型。
    if request_id and _take_ocr_cancelled(request_id):
        return jsonify({"cancelled": True})

    uploaded = (
        request.files.get("image")
        or request.files.get("file")
    )

    if raw is None and uploaded is None:
        return jsonify({
            "error": "没有检测到图片，请重新上传"
        }), 400

    if raw is None:
        raw = uploaded.read(MAX_IMAGE_BYTES + 1)

    if not raw:
        return jsonify({
            "error": "图片内容为空，请重新上传"
        }), 400

    if len(raw) > MAX_IMAGE_BYTES:
        return jsonify({
            "error": "图片过大，请上传不超过 20MB 的图片"
        }), 413

    from graph_confirmation import confirmation_owner, register_recognition, ConfirmationError
    try:
        register_recognition(confirmation_owner(), request_id, hashlib.sha256(raw).hexdigest())
    except ConfirmationError as exc:
        return jsonify({"error": "图片任务与原图不匹配，请重新选择图片。",
                        "error_code": exc.code, "request_id": request_id}), exc.status

    # Manual graph uploads are source-bound drafts, not automatic graph reads.
    # Do not start Vision, OpenCV topology recovery or even text OCR here.
    # Text is recognized separately when the user chooses its original pixels.
    if request.form.get("workflow") == "manual_graph":
        from image_evidence import decode_document_image
        try:
            checked = decode_document_image(raw, max_pixels=MAX_IMAGE_PIXELS)
            checked.close()
        except (ValueError, TypeError, OSError):
            return jsonify({"error": "这不是可读取的图片，请重新上传。"}), 400
        return jsonify({
            "manual_mode": True, "recognition_status": "manual",
            "source_sha256": hashlib.sha256(raw).hexdigest(),
            "request_id": request_id,
            "text": "", "graph_structures": [],
            "document": {"body_text": "", "graphs": [{
                "id": "G1", "name": "G1", "directed": False, "weighted": False,
                "vertices": [], "edges": []}]},
            "server_elapsed_seconds": round(time.monotonic() - started_at, 3),
            "review": {"required": True, "reasons": []},
            "manual_entry": {"graph_ai_calls": 0, "text_ocr_calls": 0},
        })

    recognition_deadline = time.monotonic() + 285
    try:
        if request.form.get("workflow") == "auto_graph":
            # Qwen's thinking draft is editable. Pixel candidates only trigger
            # scoped source-group review; text OCR remains a separate tab.
            from graph_qwen_targeted import recognize_qwen_targeted
            from graph_agent_runtime import AgentCancelled
            from graph_upload_tasks import UPLOAD_TASKS, UploadAdmissionError
            from graph_confirmation import confirmation_owner
            owner = confirmation_owner()
            try:
                with UPLOAD_TASKS.admit(owner, request_id):
                    routed = recognize_qwen_targeted(
                        raw,
                        cancelled=lambda: _ocr_is_cancelled(request_id, owner=owner),
                        request_deadline=recognition_deadline)
                if request_id and _take_ocr_cancelled(request_id, owner=owner):
                    return jsonify({"cancelled": True})
                routed.update(request_id=request_id,
                              source_sha256=hashlib.sha256(raw).hexdigest(),
                              server_elapsed_seconds=round(time.monotonic()-started_at, 3))
                return jsonify(routed)
            except AgentCancelled:
                _take_ocr_cancelled(request_id, owner=owner)
                return jsonify({"cancelled": True})
            except UploadAdmissionError as exc:
                return jsonify({"error": ("此图片正在识别，请等待当前任务。"
                                         if exc.code == "duplicate_active_task"
                                         else "当前图片识别任务较多，请稍后重试。"),
                                "error_code": exc.code, "recognition_status": "failed",
                                "request_id": request_id}), (
                                    409 if exc.code == "duplicate_active_task" else 429)
            except (ValueError, TypeError, OSError):
                return jsonify({"error": "图片无效或分辨率过大，请重新选择图片",
                                "recognition_status": "failed",
                                "request_id": request_id}), 400
            except Exception as exc:
                print(f"千问图形识别未完成：{type(exc).__name__}")
                return jsonify({"error": "图片识别未完成，模型或网络请求失败，请重试或手动补充。",
                                "recognition_status": "failed",
                                "request_id": request_id}), 503
        if _semantic_ocr_selected():
            # The selected pipeline owns bounded layout/geometry tools and
            # visual reads under one deadline; do not start the full OCR stack.
            result, local_execution = _semantic_local_result()
            if request_id and _take_ocr_cancelled(request_id):
                return jsonify({"cancelled": True})
            _record_semantic_execution(local_execution, "running")
            return _run_graph_ocr_route(raw, result, local_execution, request_id,
                                       recognition_deadline, pipeline="agent-tools", started_at=started_at)
        result = {
            "text": "",
            "text_count": 0,
            "formula_count": 0,
            "warning": None,
            "review_regions": None,
        }
        ocr_fallback_reason = None
        ocr_succeeded = False
        local_execution = {"available": OCR_AVAILABLE, "text_succeeded": False,
                           "stages": {"text": {"status": "not_run"}}}

        if OCR_AVAILABLE and recognize_image is not None:
            try:
                recognized = recognize_image(raw)
                local_execution = _local_ocr_execution(recognized)
                result = recognized
                ocr_succeeded = local_execution["text_succeeded"]
                _record_ocr_execution(local_execution, warning=bool(result.get("warning")))
                if not ocr_succeeded:
                    ocr_fallback_reason = "普通文字识别未完成"
            except OCRError as exc:
                # 模糊纯图或文字识别失败均转交 Vision，不直接拒绝图片。
                ocr_fallback_reason = str(exc)
                local_execution["text_succeeded"] = False
                local_execution["stages"]["text"] = {"status": "failed", "error_kind": type(exc).__name__}
                _record_ocr_execution(local_execution)
                print(f"普通 OCR 未得到可用文字，转纯图 Vision：{ocr_fallback_reason}")
            except Exception as exc:
                # 模型初始化/临时资源异常可能没有包装成 OCRError。
                # OCR 与 Vision 相互隔离，单路失败不应杀掉整次图片请求。
                ocr_fallback_reason = "普通文字识别暂时不可用"
                local_execution["text_succeeded"] = False
                local_execution["stages"]["text"] = {"status": "failed", "error_kind": type(exc).__name__}
                _record_ocr_execution(local_execution)
                print(f"文字 OCR 异常，改走 Vision 兜底：{type(exc).__name__}")
        else:
            ocr_fallback_reason = "普通文字 OCR 当前不可用"

        ocr_text = str(result.get("text", "") or "").strip()

        # 撤销若发生在普通 OCR 期间，到这里立即结束，不再调用 Vision。
        if request_id and _take_ocr_cancelled(request_id):
            return jsonify({"cancelled": True})

        # OCR 成功时使用它定位出的题干区域；OCR 无文字/失败时传 None，
        # 让 Vision 进入纯图模式，同时查看上下和左右局部。
        vision_regions = (
            result.get("review_regions", [])
            if ocr_succeeded
            else None
        )

        # CPU-only OpenCV graph recognition is opportunistic and bounded.
        # Any uncertainty or failure leaves the original Vision/OCR fallback intact.
        graph_cv = {'graphs': [], 'status': 'not_graph', 'regions': []}
        label_only_ocr = ocr_is_label_dominated(ocr_text)
        possible_graph = (
            len(ocr_text) < 20
            or label_only_ocr
            or bool(re.search(
                r"图|顶点|边|树|连通|邻接|路径|欧拉|哈密顿|G[1-9₁₂₃₄₅₆₇₈₉]|"
                r"\b(?:graphs?|vertices?|edges?|trees?|isomorph(?:ism|ic)?|adjacency|"
                r"euler(?:ian)?|hamilton(?:ian)?|degree|connected|directed|undirected|cycle|path)\b",
                ocr_text, re.I
            ))
        )
        # Once selected, the new pipeline owns this document's remote budget.
        # Even an unexpected exception after its second send must not restart
        # a legacy visual chain with a fresh, independent budget.
        if (graph_nextgen_enabled()
                and (possible_graph or any(r.get("role") == "figure"
                    for r in (result.get("layout") or {}).get("regions", [])))):
            return _run_graph_ocr_route(raw, result, local_execution, request_id,
                                       recognition_deadline, pipeline=active_pipeline(), started_at=started_at)

        if possible_graph:
            try:
                # The compatibility pixel readers are needed only in this
                # route. Loading their native libraries must not delay chat,
                # the homepage or deployment health checks.
                from graph_recognition import recognize_graphs
                graph_cv = recognize_graphs(raw, text_hint=ocr_text,
                                            allow_without_context=(len(ocr_text) < 20 or label_only_ocr))
                if (_env_bool("GRAPH_PATH_EVIDENCE_ENABLED", True)
                        and graph_cv.get("graphs")):
                    from graph_line_tracer import attach_line_evidence
                    graph_cv = attach_line_evidence(raw, graph_cv)
            except Exception as cv_exc:
                print(f"OpenCV 图结构识别降级：{type(cv_exc).__name__}")

        try:
            vision_result = analyze_image_structure(
                raw, ocr_text=ocr_text, review_regions=vision_regions,
                opencv_graphs=graph_cv,
                retries=0 if graph_nextgen_enabled() else 1
            )
        except Exception as exc:
            print(f"Vision 增强层异常：{type(exc).__name__}")
            vision_result = {
                "ok": False,
                "error": "图片复核暂时不可用"
            }

        # 撤销若发生在 Vision 调用期间，模型返回后立即丢弃结果。
        if request_id and _take_ocr_cancelled(request_id):
            return jsonify({"cancelled": True})

        corrected_text = ""
        visual_text = ""
        image_kind = "uncertain"
        vision_warning = None
        uncertain_fields = []

        if (
            isinstance(vision_result, dict)
            and vision_result.get("ok") is True
        ):
            image_kind = vision_result.get("image_kind", "uncertain")
            corrected_text = str(
                vision_result.get("corrected_text", "")
            ).strip()

            visual_text = str(
                vision_result.get(
                    "visual_text",
                    vision_result.get("reply", "")
                )
            ).strip()

            if visual_text == "未发现需要补充的图形结构。":
                visual_text = ""
            # Pure graph figures are useful mathematical input even when
            # they have no question text. HKUST polyhedra images used to
            # return 422 incorrectly. Do not accept unrelated photos/notes.
            graph_visual_evidence = (
                bool(graph_cv.get("graphs") or [])
                or bool(re.search(r"(?i)(?:Petersen|八面体|十二面体|二十面体|多面体).{0,120}(?:顶点|边|图)",visual_text))
                or bool(re.search(r"(?s)(?:顶点.{0,120}?(?:边|连线)|图[一二三四五六七八九十1-9].{0,150}?(?:边集|顶点))",visual_text))
            )
            if image_kind == "non_exercise" and graph_visual_evidence:
                image_kind = "uncertain"
            uncertain_fields = vision_result.get("uncertain_fields", [])
            if not isinstance(uncertain_fields, list):
                uncertain_fields = []
        else:
            if isinstance(vision_result, dict):
                vision_warning = vision_result.get("error")
            if not vision_warning:
                vision_warning = (
                    "图形结构理解暂时不可用，已保留文字识别结果。"
                )

        # Never let provisional OpenCV v1/v2 numbering overwrite real labels
        # independently read by Vision. CV topology remains in graph_structures
        # and is supplied as pixel evidence to Vision during the same request.
        cv_graphs = graph_cv.get("graphs") or []
        alignment_warnings = []
        verified_outline_text = (
            _describe_verified_outline_panels(cv_graphs)
            if graph_cv.get("detector") == "hough_blue_outline_panels"
            else ""
        )
        strict_pixel_panels = bool(verified_outline_text)
        if strict_pixel_panels and image_kind != "non_exercise":
            # Some real Stanford six-tree figures were hallucinated into
            # six-edge cycles by Vision despite the original five strokes.
            # Here every circle and >91% of blue ink are mapped to actual
            # Hough line endpoints, so use real pixel topology, not a model's
            # guessed closing edge. Other graph styles keep their old audits.
            visual_text = verified_outline_text
        elif cv_graphs and visual_text and image_kind != "non_exercise":
            visual_text, alignment_warnings = reconcile_vision_edges(
                visual_text, cv_graphs
            )
        # On genuine isomorphism exam screenshots, the original generic Vision
        # result is NOT safe as a complete edge list: curved arcs are easily
        # assigned to the wrong endpoints and crossings can be mistaken for
        # marked vertices. Run a second independent image-only edge audit.
        # Never let a failed/mismatching read trigger a confident answer.
        graph_review_issues = []
        if isinstance(vision_result, dict) and vision_result.get("ok"):
            try:
                from graph_validation import audit_graph_records
                graph_review_issues = audit_graph_records(
                    vision_result.get("graph_data") or []
                )
            except Exception as graph_check_exc:
                print(f"图结构一致性校验降级：{type(graph_check_exc).__name__}")
        fusion_issues = []
        if isinstance(vision_result, dict) and vision_result.get("ok") and cv_graphs:
            try:
                from graph_evidence_fusion import compare_pixel_vision, review_direction_and_multiplicity
                fusion_issues = compare_pixel_vision(
                    graph_cv, vision_result.get("graph_data") or []
                )
                fusion_issues.extend(review_direction_and_multiplicity(
                    graph_cv, vision_result.get("graph_data") or []
                ))
                fusion_issues = list(dict.fromkeys(fusion_issues))[:12]
                graph_review_issues.extend(fusion_issues)
            except (ImportError, OSError, TypeError, ValueError, KeyError) as fusion_exc:
                print(f"图论边集证据核对降级：{type(fusion_exc).__name__}")

        # Labeled 3+ figure slides were previously audited only by vertex
        # counts, so an invented crossing edge (b-f instead of b-e) passed.
        # Read every edge independently and require pairwise agreement.
        # This is additive: unlabelled multi-figure sheets retain their
        # existing black-dot/count-only audit below.
        # Run at most one paid independent Vision audit per uploaded image.
        # Previously a multi-edge audit could be followed by a redundant
        # vertex-count audit, sending the same source image to Qwen again.
        graph_audit_attempted = False
        directed_hint_text = ocr_text + "\n" + corrected_text + "\n" + visual_text
        directed_question_hint = bool(re.search(
            r"强连通|弱连通|强连接|弱连接|有向图|有向边|箭头|strongly connected|weakly connected",
            directed_hint_text, re.I
        ))
        candidate_panels = parse_labeled_multi_panels(visual_text)
        if (image_kind != "non_exercise"
                and not directed_question_hint
                and GRAPH_UNCERTAIN_FLAG not in visual_text
                and len(candidate_panels) >= 3):
            graph_audit_attempted = True
            graph_audit = verify_graph_image_independently(
                raw, retries=0, multi_edges=True, panel_count=len(candidate_panels)
            )
            if graph_audit.get("ok"):
                visual_text, edge_warnings, _ = review_labeled_multi_panels(
                    visual_text, graph_audit.get("graphs")
                )
                graph_review_issues.extend(edge_warnings)
            else:
                graph_review_issues.append(
                    "多幅图的完整边集未能独立复核，不能据此判定哪些是树。"
                )
                visual_text = _retain_unverified_graph_candidate(
                    GRAPH_UNCERTAIN_FLAG +
                    "\n多图逐边核验暂不可用，原始边集仅供人工核对。",
                    visual_text
                )
        question_text = (ocr_text + "\n" + corrected_text)
        # Some university sheets consist ONLY of two graph drawings and
        # vertex labels; OCR may never output the word "isomorphic".
        # Those images still need independent edge review before a graph
        # isomorphism conclusion is offered.
        two_graph_diagram = contains_two_labeled_undirected_diagrams(visual_text)
        # The two-graph auditor cannot validate a sheet containing 3+ graphs.
        # In particular, four diagrams asking "which are trees?" must NOT
        # lose their complete Vision transcript to a two-graph format error.
        iso_request = bool(re.search(r"同构|isomorph", question_text, re.I))
        # Prefer figure captions seen by Vision/OCR. CV region counts by
        # themselves can split a two-graph drawing into several fragments;
        # never bypass its independent audit on that weak signal alone.
        extra_figure_label = bool(re.search(
            r"(?i)(?<![A-Za-z0-9])(?:图\s*[3-9]\d*|G\s*_?\{?[3-9]\d*\}?)(?=\s*[（(:：、，。\s])",
            visual_text + "\n" + question_text
        ))
        tree_or_multi_question = bool(re.search(
            r"哪些|哪几|下列|多幅|多个|几幅|是否为树|是树|森林",
            question_text
        ))
        multi_panel = extra_figure_label or (
            not iso_request and len(cv_graphs) >= 3 and tree_or_multi_question
        )
        # Preserve auditing for genuinely two-graph isomorphism questions,
        # including layouts Vision could not format as two clean paragraphs.
        # Never apply the two-graph schema to four-figure comparisons.
        if (image_kind != "non_exercise" and not graph_audit_attempted
                and not multi_panel and (
                    iso_request or (
                        two_graph_diagram and not _ocr_has_exercise_evidence(question_text)
                    ))):
            graph_audit_attempted = True
            audited = verify_graph_image_independently(raw, retries=0)
            if audited.get("ok"):
                initial_graph_text = visual_text
                visual_text, iso_audit_issues, _ = review_graph_transcriptions(
                    visual_text, audited.get("graphs")
                )
                graph_review_issues.extend(iso_audit_issues)
                if GRAPH_UNCERTAIN_FLAG in visual_text:
                    visual_text = _retain_unverified_graph_candidate(
                        visual_text, initial_graph_text
                    )
            else:
                visual_text = _retain_unverified_graph_candidate(
                    GRAPH_UNCERTAIN_FLAG +
                    "\n复杂图形的独立逐边复核未完成，暂不能据此判断同构。",
                    visual_text
                )
                graph_review_issues.append(
                    "复杂图形逐边复核没有完成；请核对顶点间的弧线、交叉线和黑色实心点。"
                )

        # Single labeled crossing-edge graphs were not covered by the
        # two-graph isomorphism auditor. A real MIT A-H source was repeatedly
        # transcribed with nonexistent A-C/B-D edges, producing incorrect
        # diameter and colour-count answers. Independently audit the FULL
        # original picture before allowing those calculations.
        if (image_kind != "non_exercise" and not graph_audit_attempted
                and GRAPH_UNCERTAIN_FLAG not in visual_text):
            single_graph_claim = single_undirected_named_edges(visual_text)
            if single_graph_claim is not None:
                graph_audit_attempted = True
                independent_single = verify_graph_image_independently(
                    raw, retries=0, single=True
                )
                if independent_single.get("ok"):
                    visual_text, single_issues, _ = review_single_undirected_graph(
                        visual_text, independent_single.get("graphs")
                    )
                    graph_review_issues.extend(single_issues)
                else:
                    graph_review_issues.append(
                        "单幅有字母顶点的图未能独立逐边确认，请核对原图端点与交叉线。"
                    )
                    visual_text = GRAPH_UNCERTAIN_FLAG + (
                        "\n单幅图的边集独立复核未完成，不能可靠计算直径、色数或邻接关系。"
                    )

        # Another real MIT eight-vertex examination diagram contained a
        # spurious A-C edge and an impossible *odd* sum of degrees in Vision.
        # Invariants in a single graph transcription must not be ignored when
        # the language model later offers a plausible-looking shortest path.
        if image_kind != "non_exercise" and GRAPH_UNCERTAIN_FLAG not in visual_text:
            degree_issue = detect_named_graph_degree_inconsistency(visual_text)
            if degree_issue:
                graph_review_issues.append(degree_issue)
                visual_text = GRAPH_UNCERTAIN_FLAG + "\n" + visual_text

        # A real HKUST Petersen university image exposed an internally
        # contradictory Vision transcript: it declared 15 edges but wrote
        # 22 edge pairs. Do not silently use a named graph's textbook answer
        # to conceal incorrect structural OCR.
        if image_kind != "non_exercise" and GRAPH_UNCERTAIN_FLAG not in visual_text:
            count_issue = detect_count_inconsistency(visual_text)
            if count_issue:
                graph_review_issues.append(count_issue)
                visual_text = GRAPH_UNCERTAIN_FLAG + "\n" + visual_text

        # A real NJU university directed-diagram question revealed arrow
        # reversals and invented between-component edges. Independently
        # trace arrowheads in a second image-only read before computing
        # strong/weak connectivity. Disagreement must force review.
        if (image_kind != "non_exercise" and not graph_audit_attempted
                and re.search(r"强连通|弱连通|强连接|弱连接|strongly connected|weakly connected",question_text,re.I)
                and re.search(r"有向图|有向边|箭头|→|->",visual_text)
                and GRAPH_UNCERTAIN_FLAG not in visual_text):
            graph_audit_attempted = True
            independently_audited = verify_graph_image_independently(
                raw, retries=0, directed=True
            )
            if independently_audited.get("ok"):
                visual_text, directed_issues, _ = review_directed_graphs(
                    visual_text, independently_audited.get("graphs")
                )
                graph_review_issues.extend(directed_issues)
            else:
                graph_review_issues.append(
                    "有向图箭头和连通分量未能完成独立图像复核；请核对每一条箭头和分离的图形。"
                )
                visual_text = GRAPH_UNCERTAIN_FLAG + (
                    "\n有向图的逐箭头复核没有成功，不能可靠判断强连通或弱连通。"
                )

        # Stanford's genuinely unlabeled six-tree diagrams triggered an
        # inconsistent first Vision count (8/5/6/5/7/8). A second picture-only
        # read counts the actual dots in each separate drawing. A disagreement
        # forces manual confirmation rather than AI answering a made-up tree.
        if (image_kind != "non_exercise" and not graph_audit_attempted
                and not strict_pixel_panels
                and GRAPH_UNCERTAIN_FLAG not in visual_text
                and len(FIGURE_VERTEX_COUNT.findall(visual_text)) >= 4):
            graph_audit_attempted = True
            multigraph_audit = verify_graph_image_independently(
                raw, retries=0, count_only=True
            )
            if multigraph_audit.get("ok"):
                first_graph_text = visual_text
                visual_text, multigraph_issues, count_verified = review_multi_graph_counts(
                    visual_text, multigraph_audit.get("graphs")
                )
                if GRAPH_UNCERTAIN_FLAG in visual_text:
                    visual_text = _retain_unverified_graph_candidate(
                        visual_text, first_graph_text
                    )
                graph_review_issues.extend(multigraph_issues)
                # The Stanford six-tree regression proved that matching dot
                # counts alone do NOT certify tree isomorphism or edge sets.
                # Until each pictured topology is independently confirmed,
                # do not produce a confident classification merely because
                # there are six six-vertex drawings.
                if (count_verified and re.search(
                        r"同构|isomorph|图的分类|是否相同|互不相同",
                        question_text, re.I
                    )):
                    visual_text = GRAPH_UNCERTAIN_FLAG + (
                        "\n多幅图的顶点数已核对，但各图完整边集和同构类"
                        "没有独立核实，不能据此给出确定的图同构数量。"
                    )
                    graph_review_issues.append(
                        "多幅图的点数复核不足以证明不同构；请确认各图的完整边连接。"
                    )
            else:
                graph_review_issues.append(
                    "多幅图的顶点数独立复核未完成，不能确认每幅图的结构。"
                )
                visual_text = _retain_unverified_graph_candidate(
                    GRAPH_UNCERTAIN_FLAG +
                    "\n多图的实心顶点及边数未独立确认，不能据此推断同构或树。",
                    visual_text
                )

        # Do not certify directed Euler circuits if even the image model
        # explicitly says some arrow directions or edge endpoints cannot be
        # determined. An incorrect yes/no conclusion is worse than abstention.
        if (image_kind != "non_exercise" and
                re.search(r"欧拉|Euler", question_text, re.I) and
                has_critical_edge_or_arrow_uncertainty(visual_text) and
                GRAPH_UNCERTAIN_FLAG not in visual_text):
            graph_review_issues.append(
                "图中有向边的箭头或端点尚未确认，不能可靠判断欧拉回路；请对照原图核对。"
            )
            visual_text = GRAPH_UNCERTAIN_FLAG + "\n" + visual_text

        if cv_graphs and not visual_text and image_kind != "non_exercise":
            readable = []
            for index, graph in enumerate(cv_graphs, 1):
                vertices = graph.get("vertices") or []
                edges = graph.get("edges") or []
                unsure = graph.get("uncertain_edges") or []
                lines = [
                    f"G{index}（临时顶点编号）：检测到 {len(vertices)} 个黑点，"
                    f"{len(edges)} 条有像素依据的直线候选边。"
                ]
                if edges:
                    lines.append("候选边：" + "、".join(
                        f"{edge[0]}—{edge[1]}" for edge in edges
                        if isinstance(edge, list) and len(edge) == 2
                    ) + "。")
                if unsure or graph.get("confidence") != "high":
                    lines.append("部分连接尚未确认，未列出的边不代表不存在；请核对原图。")
                lines.append("v1/v2 等编号按图中位置排序，不等同于原有字母标签。")
                readable.append("\n".join(lines))
            visual_text = "\n\n".join(readable)

        # 撤销若发生在 Vision 调用期间，结果也直接丢弃。
        if request_id and _take_ocr_cancelled(request_id):
            return jsonify({"cancelled": True})

        # Vision 在原有同一次请求里判明为课件/笔记/照片时，不进入题目核对或 AI 解题。
        # uncertain 必须留给核对流程，避免误杀无题干的纯图论图形。
        if image_kind == "non_exercise" and not _ocr_has_exercise_evidence(ocr_text):
            return jsonify({
                "error": "这张图片看起来不是待解答的数学题目。请上传题目图片；如果只是想讨论知识点，可以直接在聊天框输入问题",
                "not_a_question": True,
            }), 422

        if image_kind == "uncertain" and not _ocr_has_exercise_evidence(ocr_text) and _looks_like_non_question_ocr(
            corrected_text or ocr_text, visual_text
        ):
            return jsonify({
                "error": "识别到的主要是知识点说明或笔记，不是待解答的题目。请上传题目图片",
                "not_a_question": True,
            }), 422

        # 两路都没有拿到任何可用内容时才真正判定识别失败。
        if not ocr_text and not corrected_text and not visual_text:
            message = (
                vision_warning
                or ocr_fallback_reason
                or "没有识别到有效的题目内容"
            )
            return jsonify({
                "error": message + " 请尝试重新拍摄、裁剪，或提高图形与背景的对比度"
            }), 400

        # Do not conceal a verified pixel-vs-vision disagreement in
        # server-only warnings. The review dialog is read-only; show the
        # unresolved discrepancy alongside the recognized graph description.
        # This does NOT promote OpenCV candidates into confirmed edges.
        if fusion_issues and image_kind != "non_exercise":
            notice = "【图形边集待核对】" + "；".join(fusion_issues)
            if notice not in visual_text:
                visual_text = (visual_text + "\n" + notice).strip()

        warnings = list(alignment_warnings) + list(graph_review_issues)
        if result.get("warning"):
            warnings.append(str(result.get("warning")))
        if ocr_fallback_reason and (corrected_text or visual_text):
            warnings.append("未识别到可用文字，已按纯图形模式解析。")
        if vision_warning and ocr_text:
            # OCR 有结果时 Vision 失败只是降级；纯图模式下如果 Vision 失败，
            # 上面已经作为整体失败返回，不再重复警告。
            warnings.append(str(vision_warning))

        display_text, review = _prepare_ocr_review(
            ocr_text, corrected_text, uncertain_fields
        )
        # Graph labels/numeric edge weights frequently flood plain OCR. This
        # modifies only the question prose, never graph_data or raw_ocr_text.
        graph_records = (
            vision_result.get("graph_data") or []
            if isinstance(vision_result, dict) and vision_result.get("ok")
            else []
        )
        graph_evidence = bool(
            cv_graphs or graph_records or ocr_is_label_dominated(ocr_text) or (
                image_kind != "non_exercise"
                and re.search(r"顶点|边集|边连接|图\s*\d|G[1-9]", visual_text, re.I)
            )
        )
        if graph_evidence:
            # Prefer original-image high-contrast OCR on book photographs.
            # If it contains no genuine prose, keep the full OCR as a guarded
            # fallback, while never leaking raw labels into the question field.
            front_candidate = clean_graph_question_text(
                result.get("front_text") or "", has_graph=True
            )
            display_text = select_graph_question_text(
                front_candidate or ocr_text, corrected_text, has_graph=True
            )
        if graph_review_issues and isinstance(review, dict):
            review["required"] = True
            review["reasons"] = list(review.get("reasons") or []) + graph_review_issues

        # The student-facing graph card is a stable STRUCTURED representation.
        # Original visual_text (including any internal uncertain markers) is
        # unchanged for the AI safety guards. Never mix model audit prose or CV
        # debug positions into the graph card.
        graph_display_data = []
        source_graphs = (
            vision_result.get("graph_data") or []
            if isinstance(vision_result, dict) and vision_result.get("ok") is True
            else []
        )
        if strict_pixel_panels:
            for idx, graph in enumerate(cv_graphs[:12], 1):
                vertices = graph.get("vertices") or []
                edges = graph.get("edges") or []
                graph_display_data.append({
                    "id": graph.get("id") or f"G{idx}",
                    "vertices": vertices,
                    "edges": [
                        {"from": pair[0], "to": pair[1]}
                        for pair in edges if isinstance(pair, (list, tuple)) and len(pair) == 2
                    ],
                    "directed": False, "weighted": False, "multigraph": False,
                    "complete": True,
                    "uncertain_edges": [],
                })
        elif isinstance(source_graphs, list) and source_graphs:
            graph_display_data = copy.deepcopy(source_graphs[:12])
            # An unsuccessful independent read does not destroy useful
            # candidate edges, but it does preclude any claim of completeness.
            if (graph_review_issues or alignment_warnings
                    or GRAPH_UNCERTAIN_FLAG in visual_text):
                for graph in graph_display_data:
                    if isinstance(graph, dict):
                        graph["complete"] = False
        elif isinstance(cv_graphs, list) and cv_graphs:
            for idx, graph in enumerate(cv_graphs[:12], 1):
                vertices = graph.get("vertices") or []
                edges = graph.get("edges") or []
                graph_display_data.append({
                    "id": graph.get("id") or f"G{idx}",
                    "vertices": vertices,
                    "edges": [
                        {"from": pair[0], "to": pair[1]}
                        for pair in edges if isinstance(pair, (list, tuple)) and len(pair) == 2
                    ],
                    "directed": graph.get("directed", "unknown"),
                    "weighted": "unknown", "multigraph": "unknown",
                    "complete": False, "uncertain_edges": [],
                })

        return jsonify(_with_local_ocr_execution({
            "text": display_text,
            "visual_text": visual_text,
            "graph_display_data": graph_display_data,
            "graph_display_version": "2026-10-22-question-graph-separation-v3",
            # 兼容旧客户端：新增字段不影响现有 text / visual_text 处理。
            "graph_structures": cv_graphs,
            "raw_ocr_text": ocr_text,
            "review": review,
            "text_count": result.get(
                "text_count",
                0
            ),
            "formula_count": result.get(
                "formula_count",
                0
            ),
            "vision_used": bool(vision_result.get("ok")) if isinstance(vision_result, dict) else False,
            "warning": "；".join(warnings) if warnings else None,
        }, local_execution))

    except OCRError as exc:
        return jsonify({
            "error": str(exc)
        }), 400

    except Exception as exc:
        print(
            f"/ocr 接口异常：{repr(exc)}"
        )
        return jsonify({
            "error": "题目识别暂时失败，请稍后重试"
        }), 500


@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "runtime_source": _RUNTIME_SOURCE,
        "recognition_budget": configured_recognition_budget(),
        "graph_nextgen_enabled": graph_nextgen_enabled(),
        "graph_nextgen_version": active_pipeline_version(),
        "graph_nextgen_engine": active_pipeline(),
        "graph_integrity_version": "2026-10-20-independent-edge-audit-v2",
        "graph_image_audit_version": "2026-10-20-v4-independent-directed-and-multigraph-vertex-audit",
        "graph_topology_revision": "2026-10-21-hough-blue-outline-cv-v3",
        "graph_vision_routing_version": "2026-10-22-graph-only-topology-v1",
        "graph_path_evidence_version": "2026-10-22-skeleton-curve-loop-multiedge-v2",
        "graph_evidence_fusion_version": "2026-10-22-direction-multiplicity-alignment-v2",
        "graph_answer_integrity_version": "2026-10-20-v1-fail-closed-university-diagrams",
        "single_graph_dual_edge_audit_version": "2026-10-20-v1-standalone-edge-compare-and-quiz-boundary",
        "chat_route_fix_version": "2026-10-20-current-user-initialized-for-all-chat-requests",
        "historical_university_repairs_version": "2026-10-20-v2-generic-ocr-hold-and-multitree-topology",
        "answer_verification_version": "2026-10-20-count-and-context-guard-v3",
    })


@app.route("/ready", methods=["GET"])
def ready():
    with _ocr_health_lock:
        semantic = _semantic_ocr_selected()
        semantic_status = (_ocr_stages.get("semantic") or {}).get("status", "not_run")
        state = {"web": "正常", "ocr_available": OCR_AVAILABLE,
                 "runtime_source": _RUNTIME_SOURCE,
                 "recognition_budget": configured_recognition_budget(),
                 "ocr_ready": _ocr_ready, "ocr_status": _ocr_status,
                 "recognition_mode": "semantic_visual" if semantic else "local_ocr_then_vision",
                 "local_ocr_required": not semantic,
                 "recognition_ready": (semantic_status in ("complete", "partial")
                                       if semantic else _ocr_ready),
                 "graph_nextgen_enabled": graph_nextgen_enabled(),
                 "graph_nextgen_version": active_pipeline_version(),
                 "graph_nextgen_engine": active_pipeline(),
                 "ocr_stages": copy.deepcopy(_ocr_stages)}
    return jsonify(state)


if __name__ == "__main__":
    port = int(
        os.environ.get("PORT", 5000)
    )

    app.run(
        host="0.0.0.0",
        port=port,
        debug=False
    )
