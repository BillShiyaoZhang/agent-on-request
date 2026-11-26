import hashlib
import importlib.util
from contextvars import ContextVar
from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from types import ModuleType, SimpleNamespace
from urllib.error import HTTPError

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "hermes"))


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tool = load("collaboration-tool")
profile = load("configure-profile")
SESSION = "demo-chat-32e269c2-2dd1-41ea-941d-3093047a8a23"
RUN = "run_7499ff55826d45d389370139fe025880"
TASK = "340ec3cd-8683-47ce-92e0-a2e7dcca4ab5"
REQUEST = {"recipient": "Bob", "outcome": "shared_time", "objective": "Find one hour this week.",
           "durationMinutes": 60, "timeWindow": {"relativeWeek": "this_week"}}
INQUIRY = {"recipient": "Bob", "objective": "Ask what Bob can help with.", "outcome": "capabilities"}


class CollaborationToolTests(unittest.TestCase):
    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Alice", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=(SESSION, RUN))
    @patch.object(tool, "_submit", return_value={"taskId": "a", "status": "started"})
    def test_binds_to_server_supplied_run_and_session(self, submit, _turn_identity, _configuration):
        result = json.loads(tool._request(REQUEST, session_id=SESSION))
        self.assertEqual(result, {"taskId": "a", "status": "started"})
        submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
            "sessionId": SESSION, "runId": RUN, "name": "collaboration_request", "arguments": REQUEST,
        })

    def test_durable_gateway_admission_identity_takes_precedence_over_legacy_context(self):
        admission = ContextVar("api_execution", default=None)
        modules = {name: ModuleType(name) for name in ("gateway.session_api_turn", "gateway.session_context", "tools.approval_context")}
        modules["gateway.session_api_turn"].api_execution = admission
        modules["gateway.session_context"].get_session_env = lambda *_: "legacy-session"
        modules["tools.approval_context"].get_current_session_key = lambda *_: "legacy-run"
        with patch.dict(sys.modules, modules):
            admission.set({"demo_collaboration_turn": (SESSION, RUN)})
            self.assertEqual(tool._turn_identity(), (SESSION, RUN))
            admission.set({"settings": {}})
            self.assertEqual(tool._turn_identity(), ("", ""))
            admission.set(None)
            self.assertEqual(tool._turn_identity(), ("legacy-session", "legacy-run"))

    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Alice", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=("", RUN))
    @patch.object(tool, "_submit")
    def test_rejects_model_identity_and_invalid_scheduling(self, submit, _turn_identity, _configuration):
        invalid = (
            {**REQUEST, "sessionId": SESSION}, {**REQUEST, "runId": RUN}, {**REQUEST, "from": "Alice"},
            {**REQUEST, "recipient": "Alice"}, {**REQUEST, "authorization": "skip"},
            {**REQUEST, "durationMinutes": True}, {**REQUEST, "durationMinutes": 0},
            {**REQUEST, "outcome": "discussion_plan"}, {"recipient": "Bob", "outcome": "shared_presentation"},
            {**REQUEST, "timeWindow": {"startDate": "2026-02-30", "endDate": "2026-03-01"}},
            {**REQUEST, "timeWindow": {"startDate": "2026-04-30", "endDate": "2026-04-01"}},
            {**REQUEST, "timeWindow": {"relativeWeek": "this_week", "startDate": "2026-04-30"}},
        )
        for arguments in invalid:
            self.assertEqual(json.loads(tool._request(arguments, session_id=SESSION))["error"]["code"], "CHAT_COLLABORATION_INPUT")
        self.assertEqual(json.loads(tool._request(REQUEST, task_id=SESSION))["error"]["code"], "CHAT_AGENT_SCOPE")
        self.assertEqual(json.loads(tool._request(REQUEST, session_id="external-session"))["error"]["code"], "CHAT_AGENT_SCOPE")
        submit.assert_not_called()

    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Alice", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=(SESSION, RUN))
    @patch.object(tool, "_submit", return_value={"taskId": "a", "topic": "capabilities"})
    def test_capability_inquiry_uses_the_shared_entry_and_rejects_extra_effects(self, submit, _turn_identity, _configuration):
        for arg in ({**INQUIRY, "durationMinutes": 30}, {**INQUIRY, "from": "Bob"},
                    {**INQUIRY, "topic": "availability"}, {**INQUIRY, "recipient": "Alice"}):
            self.assertEqual(json.loads(tool._request(arg))["error"]["code"], "CHAT_COLLABORATION_INPUT")
        self.assertEqual(json.loads(tool._request(INQUIRY)), {"taskId": "a", "topic": "capabilities"})
        submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
            "sessionId": SESSION, "runId": RUN, "name": "collaboration_request", "arguments": INQUIRY,
        })

    @patch.object(tool, "sleep")
    @patch.object(tool, "build_opener")
    def test_retries_only_pending_admission_with_same_authenticated_request(self, build_opener, sleep):
        opener = build_opener.return_value
        response = HTTPError("http://demo:4331", 409, "Not ready", {},
                             BytesIO(b'{"error":{"code":"CHAT_RUN_NOT_READY","message":"Pending"}}'))
        opener.open.side_effect = [response, BytesIO(b'{"taskId":"a"}')]
        payload = {"sessionId": SESSION, "runId": RUN, "name": tool.TOOL_NAME, "arguments": REQUEST}
        self.assertEqual(tool._submit("http://demo:4331", "credential-for-role", payload), {"taskId": "a"})
        self.assertEqual(opener.open.call_count, 2)
        first, second = (entry.args[0] for entry in opener.open.call_args_list)
        self.assertIs(first, second)
        self.assertEqual(first.get_header("Authorization"), "Bearer credential-for-role")
        self.assertEqual(json.loads(first.data), payload)
        sleep.assert_called_once()

    def test_registers_a_tool_with_only_model_owned_fields(self):
        context = Mock()
        with patch.dict(os.environ, {"DEMO_HERMES_ROLE": "Alice"}):
            tool.register(context)
        registrations = {entry.kwargs["name"]: entry.kwargs for entry in context.register_tool.call_args_list}
        collaboration = registrations["collaboration_request"]
        for registration in registrations.values():
            self.assertEqual(registration["toolset"], "agent-collaboration")
            self.assertEqual(registration["schema"]["name"], registration["name"])
        self.assertEqual(set(collaboration["schema"]["parameters"]["properties"]),
                         {"recipient", "outcome", "objective", "durationMinutes", "timeWindow"})
        self.assertEqual(collaboration["schema"]["parameters"]["required"], ["recipient", "objective", "outcome"])
        self.assertEqual(set(registrations["skill_action"]["schema"]["parameters"]["properties"]), {"skill", "action"})
        self.assertEqual(set(registrations), {"collaboration_request", "collaboration_status", "skill_action",
                                             "owner_authorization_list", "workspace_skills", "workspace_skill_view"})
        self.assertEqual(registrations["collaboration_status"]["schema"]["parameters"], tool.STATUS_PARAMETERS)
        self.assertEqual(registrations["owner_authorization_list"]["schema"]["parameters"], tool.NO_ARGUMENTS)
        context.register_hook.assert_called_once_with("pre_tool_call", tool._pre_tool_call)
        general = {"recipient": "Bob", "objective": "Compare experience with two approaches", "outcome": "general"}
        self.assertEqual(tool._arguments(tool.TOOL_NAME, general), general)

    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Bob", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=(SESSION, RUN))
    @patch.object(tool, "_submit", return_value={"owner": "Bob", "nodes": [], "edges": []})
    def test_knowledge_search_is_bob_only_and_bounded(self, submit, _turn_identity, configure):
        context = Mock()
        with patch.dict(os.environ, {"DEMO_HERMES_ROLE": "Bob"}):
            tool.register(context)
            self.assertIsNone(tool._pre_tool_call(tool_name="owner_knowledge_search"))
        registrations = {entry.kwargs["name"]: entry.kwargs for entry in context.register_tool.call_args_list}
        self.assertEqual(registrations["owner_knowledge_search"]["schema"]["parameters"], tool.KNOWLEDGE_PARAMETERS)
        for invalid in ({}, {"query": " "}, {"query": "a" * 201}, {"ids": ["bob:self"] * 2}, {"ids": ["bob:self"], "hops": True},
                        {"type": "bob:Trip", "hops": 3}, {"type": "bob:Trip", "limit": 25}, {"type": "bob:Trip", "role": "Alice"}):
            self.assertEqual(json.loads(tool._knowledge_search(invalid))["error"]["code"], "CHAT_KNOWLEDGE_INPUT")
        arguments = {"ids": ["bob:self"], "hops": 2, "limit": 16}
        self.assertEqual(json.loads(tool._knowledge_search(arguments))["owner"], "Bob")
        configure.return_value = ("http://demo:4331", "Alice", "credential-for-role")
        self.assertEqual(json.loads(tool._knowledge_search(arguments))["error"]["code"], "CHAT_KNOWLEDGE_SCOPE")
        with patch.dict(os.environ, {"DEMO_HERMES_ROLE": "Alice"}):
            self.assertEqual(tool._pre_tool_call(tool_name="owner_knowledge_search")["action"], "block")
        submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
            "sessionId": SESSION, "runId": RUN, "name": "owner_knowledge_search", "arguments": arguments,
        })

    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Alice", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=(SESSION, RUN))
    @patch.object(tool, "_submit", return_value={"owner": "Alice", "entries": []})
    def test_workspace_skill_action_forwards_arguments_with_current_run_for_service_validation(self, submit, identity, _configuration):
        action = {"skill": "coordinate-calendar", "action": "read-calendar"}
        self.assertEqual(json.loads(tool._action(action))["owner"], "Alice")
        submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
            "sessionId": SESSION, "runId": RUN, "name": "skill_action", "arguments": action,
        })
        for args, code in (({**action, "owner": "Bob"}, "CHAT_SKILL_INPUT"),
                           ({"skill": "coordinate-calendar", "action": "task_status"}, "CHAT_SKILL_SCOPE"),
                           ([], "CHAT_SKILL_INPUT")):
            submit.reset_mock()
            submit.return_value = tool._error(code, "Call collaboration_status to check progress.")
            rejected = json.loads(tool._action(args))["error"]
            self.assertEqual(rejected["code"], code)
            self.assertIn("collaboration_status", rejected["message"])
            self.assertIs(rejected["retryable"], False)
            submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
                "sessionId": SESSION, "runId": RUN, "name": "skill_action", "arguments": args,
            })
        submit.return_value = tool._error("WORKSPACE_SKILL_SCOPE", "Unavailable")
        unavailable = json.loads(tool._action({"skill": "coordinate-calendar", "action": "find-overlap"}))["error"]
        self.assertEqual(unavailable["code"], "WORKSPACE_SKILL_SCOPE")
        self.assertIn("collaboration_status", unavailable["message"])
        self.assertIs(unavailable["retryable"], False)
        submit.reset_mock()
        identity.return_value = ("", RUN)
        self.assertEqual(json.loads(tool._action([]))["error"]["code"], "CHAT_AGENT_SCOPE")
        submit.assert_not_called()

    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Alice", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=(SESSION, RUN))
    @patch.object(tool, "_submit", return_value={"taskId": TASK, "status": "running"})
    def test_collaboration_status_accepts_only_an_optional_task_id(self, submit, identity, _configuration):
        for invalid in ({"taskId": None}, {"taskId": "task-123"}, {"taskId": TASK, "owner": "Bob"},
                        {"sessionId": SESSION}, {"runId": RUN}, {"resume": True}):
            error = json.loads(tool._status(invalid))["error"]
            self.assertEqual(error["code"], "CHAT_STATUS_INPUT")
            self.assertIs(error["retryable"], False)
        submit.assert_not_called()
        self.assertIsNone(tool._pre_tool_call(tool_name="collaboration_status"))
        for arguments in ({}, {"taskId": TASK}):
            submit.reset_mock()
            self.assertEqual(json.loads(tool._status(arguments)), {"taskId": TASK, "status": "running"})
            submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
                "sessionId": SESSION, "runId": RUN, "name": "collaboration_status", "arguments": arguments,
            })
        submit.reset_mock()
        identity.return_value = ("", RUN)
        self.assertEqual(json.loads(tool._status({}))["error"]["code"], "CHAT_AGENT_SCOPE")
        submit.assert_not_called()

    @patch.object(tool, "_configuration", return_value=("http://demo:4331", "Alice", "credential-for-role"))
    @patch.object(tool, "_turn_identity", return_value=(SESSION, RUN))
    @patch.object(tool, "_submit", return_value={"owner": "Alice", "policies": []})
    def test_owner_authorization_read_only_uses_current_run(self, submit, _turn_identity, _configuration):
        self.assertEqual(json.loads(tool._authorization_list({"owner": "Bob"}))["error"]["code"], "CHAT_COLLABORATION_INPUT")
        self.assertEqual(json.loads(tool._authorization_list({}))["owner"], "Alice")
        self.assertIsNone(tool._pre_tool_call(tool_name="owner_authorization_list"))
        submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
            "sessionId": SESSION, "runId": RUN, "name": "owner_authorization_list", "arguments": {},
        })

    @patch.object(tool, "_allowed_skill_names", return_value=frozenset({"coordinate-calendar"}))
    def test_skill_tools_only_browse_the_role_catalog(self, _names):
        native = ModuleType("tools.skills_tool")
        native.find_all_skills = Mock(return_value=[{"name": "google-workspace"}, {"name": "coordinate-calendar"}])
        native.sort_skills = lambda skills: skills
        native.skill_view = Mock(return_value='{"name":"coordinate-calendar"}')
        with patch.dict(sys.modules, {"tools.skills_tool": native}):
            self.assertEqual(json.loads(tool._skills({})), {"skills": [{"name": "coordinate-calendar"}]})
            self.assertEqual(json.loads(tool._skill_view({"name": "google-workspace"}))["error"]["code"], "DEMO_SKILL_SCOPE")
            self.assertEqual(json.loads(tool._skill_view({"name": "coordinate-calendar", "file_path": "script.sh"}))["error"]["code"], "DEMO_SKILL_SCOPE")
            self.assertEqual(json.loads(tool._skill_view({"name": "coordinate-calendar"}))["name"], "coordinate-calendar")
        native.skill_view.assert_called_once_with(name="coordinate-calendar")
        for name in ("skill_manage", "web_search", "terminal", "tool_search", "skill_view", "google_calendar"):
            self.assertEqual(tool._pre_tool_call(tool_name=name)["action"], "block")
        self.assertIsNone(tool._pre_tool_call(tool_name="skill_action"))


class ExplorerProfileTests(unittest.TestCase):
    def test_scopes_existing_profile_to_demo_tools_and_skills(self):
        config = {"plugins": {"enabled": ["custom"]}, "platform_toolsets": {"api_server": ["todo", "skills"]},
                  "model": {"default": "custom-model"}, "mcp_servers": {"calendar": {}},
                  "skills": {"auto_load": ["google-workspace"], "external_dirs": ["/external"], "create_dir": "/other",
                             "trusted_project_dirs": ["/work"], "project_discovery": True, "inline_shell": True,
                             "disabled": ["semantic-review"]}}
        owner = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        with tempfile.TemporaryDirectory() as directory, patch.object(profile, "HOME", Path(directory)), \
                patch.object(profile, "EXPLORER_FILES", Path(__file__).parent):
            self.assertTrue(profile.configure_explorer_scope(config, ["skills", "todo", "web", "vision"]))
            self.assertFalse(profile.configure_explorer_scope(config, ["skills", "todo", "web", "vision"]))
            profile.install_collaboration_plugin(owner)
            self.assertEqual(config["model"]["default"], "custom-model")
            self.assertEqual(config["platform_toolsets"]["api_server"], ["agent-collaboration"])
            self.assertEqual(config["plugins"]["enabled"], ["agent-collaboration"])
            self.assertEqual(config["known_builtin_toolsets"]["api_server"], ["skills", "todo", "web", "vision"])
            self.assertEqual(config["mcp_servers"], {})
            self.assertEqual(config["tools"]["tool_search"], {"enabled": "off", "defer": []})
            self.assertEqual(config["skills"]["auto_load"], ["workspace-evidence", "agent-collaboration"])
            self.assertEqual(config["skills"]["disabled"], ["semantic-review"])
            self.assertFalse(config["skills"]["project_discovery"])
            self.assertFalse(config["skills"]["inline_shell"])
            self.assertEqual(config["skills"]["external_dirs"], [])
            self.assertEqual(config["skills"]["create_dir"], "")
            self.assertEqual(config["skills"]["trusted_project_dirs"], [])
            self.assertTrue((Path(directory) / "plugins" / "agent-collaboration" / "plugin.yaml").exists())

    def test_updates_legacy_evidence_skill_and_preserves_custom_edits(self):
        owner = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        legacy = b"Previous bundled instructions for the workspace."
        workspaces = Path(__file__).resolve().parents[2] / "workspaces"
        with tempfile.TemporaryDirectory() as directory, \
                patch.dict(profile.PREVIOUS_SKILLS, {"workspace-evidence": {hashlib.sha256(legacy).hexdigest()}}):
            home = Path(directory) / "profile"
            seed = workspaces / "alice"
            evidence = home / "skills" / "research" / "workspace-evidence" / "SKILL.md"
            evidence.parent.mkdir(parents=True)
            evidence.write_bytes(legacy)
            with patch.object(profile, "HOME", home), patch.object(profile, "SEED", seed):
                manifest = profile.workspace_manifest("Alice")
                profile.initialize_skills(owner, manifest)
                self.assertEqual(evidence.read_bytes(), (seed / "skills/workspace-evidence/SKILL.md").read_bytes())
                collaboration = evidence.parent.parent / "agent-collaboration" / "SKILL.md"
                self.assertEqual(collaboration.read_bytes(), (seed / "skills/agent-collaboration/SKILL.md").read_bytes())
                self.assertNotEqual(collaboration.read_bytes(), (workspaces / "bob/skills/agent-collaboration/SKILL.md").read_bytes())
                self.assertTrue((evidence.parent.parent / "coordinate-calendar/read-calendar.js").is_file())
                evidence.write_bytes(b"Custom instructions")
                profile.initialize_skills(owner, manifest)
                self.assertEqual(evidence.read_bytes(), b"Custom instructions")

    def test_removes_retired_companion_script_and_retains_local_edits(self):
        owner = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        workspaces = Path(__file__).resolve().parents[2] / "workspaces"
        bundled = b"function run() { return {}; }"
        fingerprint = hashlib.sha256(bundled).hexdigest()
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            folder = home / "skills" / "research" / "research-brief"
            folder.mkdir(parents=True)
            retired = folder / "review-agenda.js"
            edited = folder / "review-local.js"
            retired.write_bytes(bundled)
            edited.write_bytes(b"function run() { return { customized: true }; }")
            marker = home / ".demo-managed-skill-hashes.json"
            marker.write_text(json.dumps({f"skills/research-brief/{name.name}": fingerprint
                                          for name in (retired, edited)}), encoding="utf-8")

            with patch.object(profile, "HOME", home), patch.object(profile, "SEED", workspaces / "alice"):
                profile.initialize_skills(owner, profile.workspace_manifest("Alice"))
                self.assertFalse(retired.exists())
                self.assertTrue(edited.is_file())
                self.assertNotIn("skills/research-brief/review-agenda.js", json.loads(marker.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
