"""Bridge an authenticated Hermes owner turn to the demo collaboration service."""

from datetime import date
import json
import os
from pathlib import Path
import re
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


TOOL_NAME = "collaboration_request"
STATUS_NAME = "collaboration_status"
ACTION_NAME = "skill_action"
AUTHORIZATION_NAME = "owner_authorization_list"
KNOWLEDGE_NAME = "owner_knowledge_search"
SKILLS_NAME = "workspace_skills"
SKILL_VIEW_NAME = "workspace_skill_view"
TOOLSET = "agent-collaboration"
CALLBACK_PATH = "/api/research/chat-agent-tools"
OUTCOMES = ("shared_time", "shared_presentation", "discussion_plan", "discussion_booking", "general", "capabilities")
WEEKS = ("this_week", "next_week")
ROLES = ("Alice", "Bob")
MAX_BYTES = 8192
MAX_AUTHORIZATION_BYTES = 256 * 1024
MAX_KNOWLEDGE_BYTES = 24 * 1024
MAX_OBJECTIVE = 1000
SESSION_ID = re.compile(r"[A-Za-z0-9_-]{1,160}")
RUN_ID = re.compile(r"run_[a-f0-9]{32}")
DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
KNOWLEDGE_ID = r"^[A-Za-z0-9:_-]{1,160}$"
TASK_ID = r"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$"
DESCRIPTION = (
    "Contact the paired assistant for the owner's goal. Choose the outcome matching the actual requested result. "
    "A concrete joint deliverable may need questions or evidence from the peer as part of that same work. "
    "The objective remains private planning context. Sharing and side effects use the owning agent's authorization. "
    "When the request is accepted, report its progress to the owner while the collaboration runs in the background."
)
STATUS_DESCRIPTION = (
    "Read the current progress or verified result of an existing collaboration. "
    "Use this when the owner asks to continue, asks for an update, or asks what the peer replied. "
    "Omit taskId to use the collaboration linked to this conversation."
)
ACTION_DESCRIPTION = (
    "Run a reviewed local workspace skill action. Use coordinate-calendar / read-calendar to read your owner's simulated weekly calendar. "
    "Supply only the skill and action names. The service supplies this role's data. "
    "To check a collaboration or its result, call collaboration_status directly."
)
AUTHORIZATION_DESCRIPTION = (
    "Read your current owner's formal permission policies and approval history in this private conversation. "
    "Use these records to answer the owner. This lookup has no approval or execution effect."
)
KNOWLEDGE_DESCRIPTION = (
    "Search Bob's private workspace records for the current owner turn. Use a short literal keyword, an ontology type, "
    "or exact record IDs. Hops returns linked records; matchedIds identifies direct matches. Results include source and version. "
    "This is a read-only lookup. Use a narrower query or exact IDs when results are truncated."
)


def _object(properties, required):
    return {"type": "object", "properties": properties, "required": required, "additionalProperties": False}


PARAMETERS = _object({
    "recipient": {"type": "string", "enum": list(ROLES), "description": "The assistant the owner wants to work with."},
    "objective": {"type": "string", "minLength": 1, "maxLength": MAX_OBJECTIVE},
    "outcome": {"type": "string", "enum": list(OUTCOMES), "description": "Result contract: shared_time for a mutual time; shared_presentation for a jointly chosen talk; discussion_plan for a discussion agenda; discussion_booking for an explicitly requested venue reservation; general for other joint work; capabilities only to return the peer's publishable capability catalog."},
    "durationMinutes": {"type": "integer", "minimum": 1, "maximum": 1440, "description": "Scheduling only. One hour is 60 minutes."},
    "timeWindow": {
        "description": "Scheduling only. Use an inclusive date range in the demo's Asia/Shanghai timezone, or a relative week.",
        "oneOf": [
            _object({"relativeWeek": {"type": "string", "enum": list(WEEKS)}}, ["relativeWeek"]),
            _object({"startDate": {"type": "string", "format": "date"}, "endDate": {"type": "string", "format": "date"}},
                    ["startDate", "endDate"]),
        ],
    },
}, ["recipient", "objective", "outcome"])
NO_ARGUMENTS = _object({}, [])
STATUS_PARAMETERS = _object({"taskId": {"type": "string", "pattern": TASK_ID}}, [])
KNOWLEDGE_PARAMETERS = {
    **_object({
        "query": {"type": "string", "minLength": 1, "maxLength": 200},
        "type": {"type": "string", "pattern": KNOWLEDGE_ID},
        "ids": {"type": "array", "minItems": 1, "maxItems": 8, "uniqueItems": True,
                "items": {"type": "string", "pattern": KNOWLEDGE_ID}},
        "hops": {"type": "integer", "minimum": 0, "maximum": 2},
        "limit": {"type": "integer", "minimum": 1, "maximum": 24},
    }, []),
    "anyOf": [{"required": [key]} for key in ("query", "type", "ids")],
}
SKILL_VIEW_PARAMETERS = _object({"name": {"type": "string"}}, ["name"])
ACTION_PARAMETERS = _object({key: {"type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,79}$"}
                             for key in ("skill", "action")}, ["skill", "action"])


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def _valid_date(value):
    if not isinstance(value, str) or not DATE.fullmatch(value):
        raise ValueError("Expected a calendar date")
    return date.fromisoformat(value)


def _knowledge_arguments(args):
    if not isinstance(args, dict) or not args.keys() <= KNOWLEDGE_PARAMETERS["properties"].keys():
        raise ValueError("Unknown knowledge search fields")
    if "query" in args and (not isinstance(args["query"], str) or not 0 < len(args["query"].strip()) <= 200):
        raise ValueError("Provide a short keyword")
    if "type" in args and (not isinstance(args["type"], str) or not re.fullmatch(KNOWLEDGE_ID, args["type"])):
        raise ValueError("Provide an ontology type")
    if "ids" in args:
        ids = args["ids"]
        if (not isinstance(ids, list) or not 0 < len(ids) <= 8
                or not all(isinstance(id_, str) and re.fullmatch(KNOWLEDGE_ID, id_) for id_ in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError("Provide up to eight distinct record IDs")
    for key, minimum, maximum in (("hops", 0, 2), ("limit", 1, 24)):
        if key in args and (type(args[key]) is not int or not minimum <= args[key] <= maximum):
            raise ValueError("Provide a bounded query")
    if not args.keys() & {"query", "type", "ids"}:
        raise ValueError("Provide a search selector")
    return args


def _arguments(name, args):
    if name == KNOWLEDGE_NAME:
        return _knowledge_arguments(args)
    if name == STATUS_NAME:
        if not isinstance(args, dict) or not args.keys() <= {"taskId"}:
            raise ValueError("Choose the ID of an existing collaboration")
        task_id = args.get("taskId")
        if "taskId" in args and (not isinstance(task_id, str) or not re.fullmatch(TASK_ID, task_id)):
            raise ValueError("Choose the ID of an existing collaboration")
        return args
    if name == AUTHORIZATION_NAME:
        if not isinstance(args, dict) or args:
            raise ValueError("Read only the authenticated owner's permission records")
        return args
    if not isinstance(args, dict) or not args.keys() <= PARAMETERS["properties"].keys():
        raise ValueError("Unknown collaboration fields")
    if args.get("recipient") not in ROLES:
        raise ValueError("Invalid recipient")
    objective = args.get("objective")
    if not isinstance(objective, str) or not 0 < len(objective.strip()) <= MAX_OBJECTIVE:
        raise ValueError("Invalid collaboration objective")
    if args.get("outcome") not in OUTCOMES:
        raise ValueError("Invalid outcome")
    if args.get("outcome") != "shared_time" and ("durationMinutes" in args or "timeWindow" in args):
        raise ValueError("Schedule constraints require a shared-time outcome")
    if "durationMinutes" in args and (type(args["durationMinutes"]) is not int or not 1 <= args["durationMinutes"] <= 1440):
        raise ValueError("Invalid duration")
    if "timeWindow" in args:
        window = args["timeWindow"]
        if not isinstance(window, dict):
            raise ValueError("Invalid time window")
        if window.keys() == {"relativeWeek"} and window["relativeWeek"] in WEEKS:
            return args
        if window.keys() != {"startDate", "endDate"} or _valid_date(window["endDate"]) < _valid_date(window["startDate"]):
            raise ValueError("Invalid time window")
    return args


def _configuration():
    from hermes_cli.config import load_env

    origin = os.environ.get("DEMO_COLLABORATION_GATEWAY_URL", "http://demo:4331").rstrip("/")
    url = urlsplit(origin)
    if (url.scheme not in {"http", "https"} or url.hostname not in {"demo", "127.0.0.1", "localhost", "::1"}
            or url.username or url.password or url.path or url.query or url.fragment):
        raise ValueError("Invalid collaboration service origin")
    role = os.environ.get("DEMO_HERMES_ROLE")
    key = load_env().get("API_SERVER_KEY", "")
    if role not in ROLES or not re.fullmatch(r"[!-~]{16,512}", key):
        raise ValueError("Unavailable collaboration identity")
    return origin, role, key


def _turn_identity():
    # The durable gateway FIFO keeps a stable session and exact server-minted
    # /v1/runs ID in its private admission context, including after compression.
    from gateway.session_api_turn import api_execution
    from gateway.session_context import get_session_env
    from tools.approval_context import get_current_session_key

    active = api_execution.get()
    if active is not None:
        return active.get("demo_collaboration_turn", ("", ""))
    # The pinned legacy executor provides the same identity directly.
    return get_session_env("HERMES_SESSION_CHAT_ID", ""), get_current_session_key("")


def _json_reply(response, max_bytes=MAX_BYTES):
    content = response.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise ValueError("Oversized collaboration service response")
    value = json.loads(content)
    if not isinstance(value, dict):
        raise ValueError("Invalid collaboration service response")
    return value


def _error(code, message, *, retryable=None):
    detail = {"code": code, "message": message}
    if retryable is not None:
        detail["retryable"] = retryable
    return {"ok": False, "error": detail}


def _submit(origin, key, payload):
    data = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(data) > MAX_BYTES:
        raise ValueError("Oversized collaboration request")
    request = Request(origin + CALLBACK_PATH, data=data, method="POST", headers={
        "Authorization": "Bearer " + key,
        "Accept": "application/json",
        "Content-Type": "application/json",
    })
    opener = build_opener(ProxyHandler({}), NoRedirect())
    # The model can call a tool before Node has persisted the gateway's admission
    # response. Retry only that explicit response, carrying the same exact run ID.
    for attempt in range(4):
        try:
            with opener.open(request, timeout=8) as response:
                reply_limit = {AUTHORIZATION_NAME: MAX_AUTHORIZATION_BYTES, KNOWLEDGE_NAME: MAX_KNOWLEDGE_BYTES}.get(payload["name"], MAX_BYTES)
                return _json_reply(response, reply_limit)
        except HTTPError as rejected:
            with rejected:
                try:
                    detail = _json_reply(rejected).get("error", {})
                except (ValueError, OSError):
                    detail = {}
                code = detail.get("code") if isinstance(detail, dict) else None
                if rejected.code == 409 and code == "CHAT_RUN_NOT_READY" and attempt < 3:
                    sleep(0.25 * (attempt + 1))
                    continue
                if rejected.code < 500 and isinstance(code, str) and re.fullmatch(r"[A-Z0-9_]{1,100}", code):
                    message = detail.get("message")
                    if isinstance(message, str):
                        return _error(code, message[:500])
                return _error("CHAT_COLLABORATION_REJECTED", "The collaboration service rejected the request.")


def _call(name, args):
    try:
        # The service checks and counts action errors against this authenticated turn.
        arguments = args if name == ACTION_NAME else _arguments(name, args)
        origin, role, key = _configuration()
        if name == KNOWLEDGE_NAME and role != "Bob":
            return json.dumps(_error("CHAT_KNOWLEDGE_SCOPE", "This lookup is available in Bob's active owner conversation."))
        if name == TOOL_NAME and arguments.get("recipient") == role:
            raise ValueError("The sender and recipient must differ")
        # Both IDs originate in the Hermes gateway's tool-worker context.
        # The model supplies only the tool arguments.
        session_id, run_id = _turn_identity()
        if (not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id)
                or not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id)):
            return json.dumps(_error("CHAT_AGENT_SCOPE", "This tool requires an active demo owner turn."))
        payload = {"sessionId": session_id, "runId": run_id, "name": name, "arguments": arguments}
        result = _submit(origin, key, payload)
        detail = result.get("error")
        if name == ACTION_NAME and isinstance(detail, dict):
            code = detail.get("code")
            if code == "WORKSPACE_SKILL_SCOPE":
                result = _error(code, "That action is unavailable in this owner conversation. "
                                "Use collaboration_status to check an existing collaboration, then report its current state.",
                                retryable=False)
            elif code in {"CHAT_SKILL_INPUT", "CHAT_SKILL_SCOPE"}:
                detail["retryable"] = False
        return json.dumps(result, ensure_ascii=False)
    except (URLError, OSError, TimeoutError):
        result = _error("CHAT_COLLABORATION_UNAVAILABLE", "The collaboration service is temporarily unavailable.")
    except (ValueError, TypeError):
        if name == KNOWLEDGE_NAME:
            result = _error("CHAT_KNOWLEDGE_INPUT", "Provide a short keyword, type, or up to eight exact record IDs.")
        elif name == STATUS_NAME:
            result = _error("CHAT_STATUS_INPUT", "Supply only the existing task ID or use an empty object for this conversation.",
                            retryable=False)
        elif name == ACTION_NAME:
            result = _error("CHAT_SKILL_INPUT", "Supply only the skill and its local action name. "
                            "For a collaboration update, call collaboration_status directly.", retryable=False)
        else:
            result = _error("CHAT_COLLABORATION_INPUT", "Choose a peer and valid parameters for the request.")
    return json.dumps(result)


def _request(args, **_context):
    return _call(TOOL_NAME, args)


def _status(args, **_context):
    return _call(STATUS_NAME, args)


def _action(args, **_context):
    return _call(ACTION_NAME, args)


def _authorization_list(args, **_context):
    return _call(AUTHORIZATION_NAME, args)


def _knowledge_search(args, **_context):
    return _call(KNOWLEDGE_NAME, args)


def _allowed_skill_names():
    from demo_skill_scope import manifest_skill_names

    manifest = json.loads(Path("/workspace/seed/manifest.json").read_text(encoding="utf-8"))
    role = os.environ.get("DEMO_HERMES_ROLE")
    if role not in ROLES or manifest.get("role") != role:
        raise ValueError("Skill catalog must match the demo's role")
    return manifest_skill_names(manifest["files"])


def _skills(args, **_context):
    from tools.skills_tool import find_all_skills, sort_skills

    try:
        if not isinstance(args, dict) or args:
            raise ValueError("List the current role's skills")
        allowed = _allowed_skill_names()
        skills = [skill for skill in find_all_skills() if skill["name"] in allowed]
        return json.dumps({"skills": sort_skills(skills)}, ensure_ascii=False)
    except (OSError, KeyError, TypeError, ValueError):
        return json.dumps(_error("DEMO_SKILL_SCOPE", "The current role's demo skill catalog is unavailable."))


def _skill_view(args, **_context):
    from tools.skills_tool import skill_view

    try:
        if not isinstance(args, dict) or args.keys() != {"name"} or args["name"] not in _allowed_skill_names():
            raise ValueError("Choose an installed demo skill")
        return skill_view(name=args["name"])
    except (OSError, KeyError, TypeError, ValueError):
        return json.dumps(_error("DEMO_SKILL_SCOPE", "Choose a skill from workspace_skills for this role."))


def _pre_tool_call(tool_name="", **_context):
    if (tool_name in {TOOL_NAME, STATUS_NAME, ACTION_NAME, AUTHORIZATION_NAME, SKILLS_NAME, SKILL_VIEW_NAME}
            or tool_name == KNOWLEDGE_NAME and os.environ.get("DEMO_HERMES_ROLE") == "Bob"):
        return None
    return {"action": "block", "message": "Use the local workspace and collaboration tools in this demo."}


def register(ctx):
    ctx.register_tool(name=TOOL_NAME, toolset=TOOLSET, schema={
        "name": TOOL_NAME, "description": DESCRIPTION, "parameters": PARAMETERS,
    }, handler=_request, description=DESCRIPTION)
    ctx.register_tool(name=ACTION_NAME, toolset=TOOLSET, schema={
        "name": ACTION_NAME, "description": ACTION_DESCRIPTION, "parameters": ACTION_PARAMETERS,
    }, handler=_action, description=ACTION_DESCRIPTION)
    for name, description, parameters, handler in (
        (STATUS_NAME, STATUS_DESCRIPTION, STATUS_PARAMETERS, _status),
        (AUTHORIZATION_NAME, AUTHORIZATION_DESCRIPTION, NO_ARGUMENTS, _authorization_list),
        (SKILLS_NAME, "List the current role's installed, enabled demo skills.", NO_ARGUMENTS, _skills),
        (SKILL_VIEW_NAME, "Read a demo skill from workspace_skills by name.", SKILL_VIEW_PARAMETERS, _skill_view),
    ):
        ctx.register_tool(name=name, toolset=TOOLSET, schema={
            "name": name, "description": description, "parameters": parameters,
        }, handler=handler, description=description)
    if os.environ.get("DEMO_HERMES_ROLE") == "Bob":
        ctx.register_tool(name=KNOWLEDGE_NAME, toolset=TOOLSET, schema={
            "name": KNOWLEDGE_NAME, "description": KNOWLEDGE_DESCRIPTION, "parameters": KNOWLEDGE_PARAMETERS,
        }, handler=_knowledge_search, description=KNOWLEDGE_DESCRIPTION)
    ctx.register_hook("pre_tool_call", _pre_tool_call)
