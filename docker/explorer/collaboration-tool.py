"""Bridge an authenticated Hermes owner turn to the demo collaboration service."""

from datetime import date
import json
import os
import re
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


TOOL_NAME = "collaboration_request"
TOOLSET = "agent-collaboration"
CALLBACK_PATH = "/api/research/chat-agent-tools"
WORKFLOWS = ("schedule", "select_presentation", "prepare_discussion", "general")
WEEKS = ("this_week", "next_week")
ROLES = ("Alice", "Bob")
MAX_BYTES = 8192
MAX_OBJECTIVE = 1000
SESSION_ID = re.compile(r"[A-Za-z0-9_-]{1,160}")
RUN_ID = re.compile(r"run_[a-f0-9]{32}")
DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
DESCRIPTION = (
    "Start collaboration with the paired assistant when the owner wants their participation. "
    "Use the agent-collaboration skill, choose the kind of work, and provide a short objective. "
    "For scheduling, send the requested duration in minutes and optional dates or relative week. "
    "The objective is private planning context. An accepted request starts coordination and does not disclose data, approve actions, or confirm a booking."
)


def _object(properties, required):
    return {"type": "object", "properties": properties, "required": required, "additionalProperties": False}


PARAMETERS = _object({
    "recipient": {"type": "string", "enum": list(ROLES), "description": "The assistant the owner wants to work with."},
    "workflow": {"type": "string", "enum": list(WORKFLOWS), "description": "Use general for other collaboration goals."},
    "objective": {"type": "string", "minLength": 1, "maxLength": MAX_OBJECTIVE},
    "durationMinutes": {"type": "integer", "minimum": 1, "maximum": 1440, "description": "Scheduling only. One hour is 60 minutes."},
    "timeWindow": {
        "description": "Scheduling only. Use an inclusive date range in the demo's Asia/Shanghai timezone, or a relative week.",
        "oneOf": [
            _object({"relativeWeek": {"type": "string", "enum": list(WEEKS)}}, ["relativeWeek"]),
            _object({"startDate": {"type": "string", "format": "date"}, "endDate": {"type": "string", "format": "date"}},
                    ["startDate", "endDate"]),
        ],
    },
}, ["recipient", "workflow"])


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def _valid_date(value):
    if not isinstance(value, str) or not DATE.fullmatch(value):
        raise ValueError("Expected a calendar date")
    return date.fromisoformat(value)


def _arguments(args):
    if not isinstance(args, dict) or not args.keys() <= PARAMETERS["properties"].keys():
        raise ValueError("Unknown collaboration fields")
    if args.get("recipient") not in ROLES or args.get("workflow") not in WORKFLOWS:
        raise ValueError("Invalid recipient or workflow")
    if args["workflow"] == "general" and "objective" not in args:
        raise ValueError("Open-ended collaboration requires an objective")
    if "objective" in args and (not isinstance(args["objective"], str)
                                or not 0 < len(args["objective"].strip()) <= MAX_OBJECTIVE):
        raise ValueError("Invalid collaboration objective")
    if args["workflow"] != "schedule" and ("durationMinutes" in args or "timeWindow" in args):
        raise ValueError("Schedule parameters require a scheduling workflow")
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


def _json_reply(response):
    content = response.read(MAX_BYTES + 1)
    if len(content) > MAX_BYTES:
        raise ValueError("Oversized collaboration service response")
    value = json.loads(content)
    if not isinstance(value, dict):
        raise ValueError("Invalid collaboration service response")
    return value


def _error(code, message):
    return {"ok": False, "error": {"code": code, "message": message}}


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
                return _json_reply(response)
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


def _request(args, **_context):
    try:
        arguments = _arguments(args)
        origin, role, key = _configuration()
        if arguments["recipient"] == role:
            raise ValueError("The sender and recipient must differ")
        # Both IDs originate in the Hermes gateway's tool-worker context.
        # The model supplies only the validated object above.
        session_id, run_id = _turn_identity()
        if (not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id)
                or not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id)):
            return json.dumps(_error("CHAT_AGENT_SCOPE", "This tool requires an active demo owner turn."))
        payload = {"sessionId": session_id, "runId": run_id, "name": TOOL_NAME, "arguments": arguments}
        return json.dumps(_submit(origin, key, payload), ensure_ascii=False)
    except (URLError, OSError, TimeoutError):
        result = _error("CHAT_COLLABORATION_UNAVAILABLE", "The collaboration service is temporarily unavailable.")
    except (ValueError, TypeError):
        result = _error("CHAT_COLLABORATION_INPUT", "Choose a peer, workflow, and valid collaboration parameters.")
    return json.dumps(result)


def register(ctx):
    ctx.register_tool(name=TOOL_NAME, toolset=TOOLSET, schema={
        "name": TOOL_NAME, "description": DESCRIPTION, "parameters": PARAMETERS,
    }, handler=_request, description=DESCRIPTION)
