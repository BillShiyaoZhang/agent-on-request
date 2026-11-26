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


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tool = load("collaboration-tool")
profile = load("configure-profile")
SESSION = "demo-chat-32e269c2-2dd1-41ea-941d-3093047a8a23"
RUN = "run_7499ff55826d45d389370139fe025880"
REQUEST = {"recipient": "Bob", "outcome": "shared_time", "objective": "Find one hour this week.",
           "durationMinutes": 60, "timeWindow": {"relativeWeek": "this_week"}}
INQUIRY = {"recipient": "Bob", "topic": "capabilities"}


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
    def test_capability_inquiry_does_not_forward_objectives_or_identity(self, submit, _turn_identity, _configuration):
        for arg in ({**INQUIRY, "objective": "Start a mapping"}, {**INQUIRY, "from": "Bob"},
                    {**INQUIRY, "topic": "availability"}, {**INQUIRY, "recipient": "Alice"}):
            self.assertEqual(json.loads(tool._inquire(arg))["error"]["code"], "CHAT_COLLABORATION_INPUT")
        self.assertEqual(json.loads(tool._inquire(INQUIRY)), {"taskId": "a", "topic": "capabilities"})
        submit.assert_called_once_with("http://demo:4331", "credential-for-role", {
            "sessionId": SESSION, "runId": RUN, "name": "peer_inquiry", "arguments": INQUIRY,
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
        tool.register(context)
        collaboration, inquiry = (entry.kwargs for entry in context.register_tool.call_args_list)
        for registration in (collaboration, inquiry):
            self.assertEqual(registration["toolset"], "agent-collaboration")
            self.assertEqual(registration["schema"]["name"], registration["name"])
        self.assertEqual(set(collaboration["schema"]["parameters"]["properties"]),
                         {"recipient", "outcome", "objective", "durationMinutes", "timeWindow"})
        self.assertEqual(collaboration["schema"]["parameters"]["required"], ["recipient", "objective"])
        self.assertEqual(inquiry["schema"]["name"], "peer_inquiry")
        self.assertEqual(set(inquiry["schema"]["parameters"]["properties"]), {"recipient", "topic"})
        self.assertEqual(tool._arguments(tool.TOOL_NAME, {"recipient": "Bob", "objective": "Compare experience with two approaches"}),
                         {"recipient": "Bob", "objective": "Compare experience with two approaches"})


class ExplorerProfileTests(unittest.TestCase):
    def test_adds_managed_toolset_and_skill_to_existing_profile_once(self):
        config = {"plugins": {"enabled": ["custom"]}, "platform_toolsets": {"api_server": ["todo", "skills"]},
                  "model": {"default": "custom-model"}, "skills": {"auto_load": ["workspace-evidence"]}}
        owner = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        with tempfile.TemporaryDirectory() as directory, patch.object(profile, "HOME", Path(directory)), \
                patch.object(profile, "EXPLORER_FILES", Path(__file__).parent):
            self.assertTrue(profile.configure_collaboration(config, owner))
            self.assertFalse(profile.configure_collaboration(config, owner))
            self.assertEqual(config["model"]["default"], "custom-model")
            self.assertEqual(config["platform_toolsets"]["api_server"], ["todo", "skills", "agent-collaboration"])
            self.assertEqual(config["plugins"]["enabled"], ["custom", "agent-collaboration"])
            self.assertEqual(config["skills"]["auto_load"], ["workspace-evidence", "agent-collaboration"])
            self.assertTrue((Path(directory) / "plugins" / "agent-collaboration" / "plugin.yaml").exists())

    def test_updates_legacy_evidence_skill_and_preserves_custom_edits(self):
        owner = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        legacy = b"Previous bundled instructions for the workspace."
        bundled_files = Path(__file__).parent
        with tempfile.TemporaryDirectory() as directory, patch.object(profile, "EXPLORER_FILES", bundled_files), \
                patch.dict(profile.PREVIOUS_SKILLS, {"workspace-evidence": {hashlib.sha256(legacy).hexdigest()}}):
            home = Path(directory) / "profile"
            seed = Path(directory) / "seed"
            seed.mkdir()
            (seed / "manifest.json").write_text('{"role":"Alice","files":{}}', encoding="utf-8")
            evidence = home / "skills" / "research" / "workspace-evidence" / "SKILL.md"
            evidence.parent.mkdir(parents=True)
            evidence.write_bytes(legacy)
            with patch.object(profile, "HOME", home), patch.object(profile, "SEED", seed):
                profile.initialize_skills("Alice", owner)
                self.assertEqual(evidence.read_bytes(), (bundled_files / "alice" / "workspace-evidence.md").read_bytes())
                collaboration = evidence.parent.parent / "agent-collaboration" / "SKILL.md"
                self.assertEqual(collaboration.read_bytes(), (bundled_files / "alice" / "agent-collaboration.md").read_bytes())
                self.assertNotEqual(collaboration.read_bytes(), (bundled_files / "bob" / "agent-collaboration.md").read_bytes())
                evidence.write_bytes(b"Custom instructions")
                profile.initialize_skills("Alice", owner)
                self.assertEqual(evidence.read_bytes(), b"Custom instructions")


if __name__ == "__main__":
    unittest.main()
