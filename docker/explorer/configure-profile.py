"""Set up an independent Hermes conversation profile for one owner role."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import sys
from tempfile import NamedTemporaryFile

sys.path.insert(0, "/opt/hermes")
from demo_codex_luna import configure_codex_luna, load_access_token
from demo_skill_scope import archive_unscoped_skills, configure_skill_sources, manifest_skill_names

HOME = Path("/opt/data")
SEED = Path("/workspace/seed")
KEY = Path("/run/demo-gateway-auth/key")
ENTRYPOINT = "/opt/hermes/docker/entrypoint-dispatch.sh"
EXPLORER_FILES = Path("/opt/demo-explorer")
COLLABORATION = "agent-collaboration"
PREVIOUS_SKILLS = {
    "workspace-evidence": {
        "f28696a8da6e79c5f0b050104409fa33e2ce3b2ba3f9be586e9e2ca67b5a115b",
        "65710666ff42450c83aa7a09402270a2bb0e3d401a37b3f2abfa9680940df2c0",
        "7d7112fe77407bb89640de6e0fdddc10f700d4c803f26367c3619d418b34e926",
        "912ffcd9a09d38674a1db73320404c0c38d97bd8d65ec4569f5c8833cb8e85ec",
    },
    COLLABORATION: {
        "65b7bcc2b47c587fedcb2da7f811fb618d8157562e79c13707c524a3cfd27289",
        "a09fff305df46e213320ef391651c82a4557343a8d9a1859da5480179abdb5c3",
        "c5a6fe484548c061d36b6318b3c1b7e8c16b6012b5f0003727ca754075c1cbf0",
    },
    "authorization-memory": {"ec01722f742f1e2cd2a1089c35e8d0fef1090db64133da019f01ff401ab93731"},
    "coordinate-calendar": {"885dfb281a3a122454cd68ce41d4d20d414eae6de02cb0730612a4831c21ba82"},
    "research-brief": {"c863a399bd64dd5313e003c1086deb562df03874d31647cc7e252acace83d656"},
    "semantic-review": {"7849f99e6c4edf785b67560080fc9e64fb2a135a933275ed76c2251ab3a28cfe"},
    "cross-domain-brief": {"bc301c8a5c082e97073444a87bf98d2b227305b93e6da263b41b960cf521e80d"},
    "synthesize-findings": {"9a4578d6b1b7d94511efa41ab059b693f9361c46ce6c11b6fa09775edc1b88d0"},
}


def private_file(path, owner):
    if os.geteuid() == 0:
        os.chown(path, owner.pw_uid, owner.pw_gid)
    os.chmod(path, 0o600)


def workspace_manifest(role):
    manifest = json.loads((SEED / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("role") != role:
        raise ValueError("The explorer must use its owner's workspace seed")
    return manifest


def initialize_skills(owner, manifest):
    folder = HOME / "skills" / "research"
    folder.mkdir(parents=True, exist_ok=True)
    marker = HOME / ".demo-managed-skill-hashes.json"
    if marker.is_symlink():
        raise ValueError("Unexpected managed skill hash state")
    previous = json.loads(marker.read_text(encoding="utf-8")) if marker.exists() else {}
    current = {}
    names = manifest_skill_names(manifest["files"])
    for relative, record in manifest["files"].items():
        match = re.fullmatch(r"skills/([a-z0-9-]+)/(SKILL\.md|[a-z0-9-]+\.js)", relative)
        if not match or match[1] not in names:
            continue
        name, filename = match.groups()
        source = (SEED / relative).read_bytes()
        expected = record.get("sha256")
        if hashlib.sha256(source).hexdigest() != expected:
            raise ValueError("Explorer skill differs from its role manifest")
        destination = folder / name / filename
        if destination.is_symlink() or destination.parent.is_symlink():
            raise ValueError("Unexpected role skill path")
        destination.parent.mkdir(exist_ok=True)
        installed = hashlib.sha256(destination.read_bytes()).hexdigest() if destination.exists() else None
        managed = installed is None or installed == previous.get(relative)
        if filename == "SKILL.md":
            managed = managed or installed in PREVIOUS_SKILLS.get(name, ())
        if (managed or filename.endswith(".js")) and installed != expected:
            destination.write_bytes(source)
            private_file(destination, owner)
        current[relative] = expected
    # Keep local edits when a subsequent seed removes a companion script.
    for relative in previous.keys() - current.keys():
        match = re.fullmatch(r"skills/([a-z0-9-]+)/([a-z0-9-]+\.js)", relative)
        if not match or match[1] not in names:
            continue
        destination = folder / match[1] / match[2]
        if destination.is_symlink() or destination.parent.is_symlink():
            raise ValueError("Unexpected role skill path")
        if destination.is_file() and hashlib.sha256(destination.read_bytes()).hexdigest() == previous[relative]:
            destination.unlink()
    if current != previous:
        with NamedTemporaryFile(dir=HOME, encoding="utf-8", mode="w", delete=False) as output:
            json.dump(current, output)
            output.write("\n")
        os.replace(output.name, marker)
        private_file(marker, owner)


def install_collaboration_plugin(owner):
    folder = HOME / "plugins" / COLLABORATION
    if folder.parent.is_symlink() or folder.is_symlink():
        raise ValueError("Unexpected explorer plugin path")
    folder.mkdir(parents=True, exist_ok=True)
    files = {
        "__init__.py": (EXPLORER_FILES / "collaboration-tool.py").read_bytes(),
        "plugin.yaml": b"name: agent-collaboration\nversion: 1.0.0\ndescription: Start scoped collaboration from an owner conversation.\n",
    }
    for name, content in files.items():
        destination = folder / name
        if destination.is_symlink():
            raise ValueError("Unexpected explorer plugin file path")
        if not destination.exists() or destination.read_bytes() != content:
            destination.write_bytes(content)
            private_file(destination, owner)


def configure_explorer_scope(config, builtin_toolsets):
    previous = deepcopy(config)
    config.setdefault("platform_toolsets", {})["api_server"] = [COLLABORATION]
    config.setdefault("known_builtin_toolsets", {})["api_server"] = list(builtin_toolsets)
    config.setdefault("known_plugin_toolsets", {})["api_server"] = [COLLABORATION]
    config.setdefault("plugins", {})["enabled"] = [COLLABORATION]
    config["mcp_servers"] = {}
    if not isinstance(config.get("tools"), dict):
        config["tools"] = {}
    config["tools"]["tool_search"] = {"enabled": "off", "defer": []}
    configure_skill_sources(config, auto_load=("workspace-evidence", COLLABORATION))
    return config != previous


def configure(key, owner, codex_available=False):
    from hermes_cli.config import load_env, require_readable_config_before_write, save_config, save_env_value
    from hermes_cli.tools_config import CONFIGURABLE_TOOLSETS

    config_path = HOME / "config.yaml"
    env_path = HOME / ".env"
    if any(file.is_symlink() for file in (config_path, env_path, KEY)):
        raise ValueError("Unexpected explorer profile symlink")
    saved = require_readable_config_before_write(config_path)
    values = load_env()
    gateway_key = values.get("API_SERVER_KEY") or secrets.token_hex(32)
    if not re.fullmatch(r"[!-~]{16,512}", gateway_key):
        raise ValueError("Invalid explorer gateway credential")
    for name, value in (("MINIMAX_CN_API_KEY", key), ("API_SERVER_KEY", gateway_key)):
        if values.get(name) != value:
            save_env_value(name, value)
            private_file(env_path, owner)
    is_new_profile = not config_path.exists()
    if is_new_profile:
        saved.update({
            "model": {"provider": "minimax-cn", "default": "MiniMax-M3.1-Flash"},
            "fallback_providers": [],
            "memory": {"memory_enabled": False, "user_profile_enabled": False},
            "skills": {"write_approval": True},
            "agent": {"api_max_retries": 1, "background_review": {"enabled": False}},
        })
    install_collaboration_plugin(owner)
    scope_changed = configure_explorer_scope(saved, (name for name, *_ in CONFIGURABLE_TOOLSETS))
    codex_changed = configure_codex_luna(saved, codex_available)
    if is_new_profile or scope_changed or codex_changed:
        save_config(saved, strip_defaults=False)
        private_file(config_path, owner)
    return gateway_key


def main():
    role = os.environ["DEMO_HERMES_ROLE"]
    if role not in {"Alice", "Bob"} or Path(os.environ["HERMES_HOME"]).resolve() != HOME:
        raise ValueError("The explorer requires a dedicated role profile")
    key = Path("/run/secrets/minimax_cn_api_key").read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{16,512}", key):
        raise ValueError("Set MINIMAX_CN_API_KEY for the explorer role")
    codex_available = load_access_token()
    owner = pwd.getpwnam("hermes")
    # Initialize Hermes as its runtime owner. Stock s6 skips recursive ownership
    # repair when the volume's top directory already belongs to Hermes.
    for folder in (HOME, HOME / "logs", HOME / "skills", HOME / "skills" / "research", HOME / "plugins",
                   HOME / "sessions", HOME / "memories", HOME / "image_cache", HOME / "audio_cache"):
        folder.mkdir(exist_ok=True)
        if folder.is_symlink():
            raise ValueError("Unexpected explorer profile directory symlink")
        os.chown(folder, owner.pw_uid, owner.pw_gid)
    env_lock = HOME / ".env.lock"
    if env_lock.is_symlink():
        raise ValueError("Unexpected explorer environment lock symlink")
    if env_lock.exists():
        os.chown(env_lock, owner.pw_uid, owner.pw_gid)
    manifest = workspace_manifest(role)
    # Install and archive as the setup user so older root-owned skill directories
    # can receive new code files. Installed files are owned by the runtime user.
    archive_unscoped_skills(HOME, manifest_skill_names(manifest["files"]), owner)
    initialize_skills(owner, manifest)
    os.setegid(owner.pw_gid)
    os.seteuid(owner.pw_uid)
    try:
        gateway_key = configure(key, owner, codex_available)
    finally:
        os.seteuid(0)
        os.setegid(0)
    with NamedTemporaryFile(dir=KEY.parent, encoding="ascii", mode="w", delete=False) as file:
        file.write(gateway_key + "\n")
        file.flush()
        os.fchown(file.fileno(), 1000, 1000)
        os.fchmod(file.fileno(), 0o400)
        os.replace(file.name, KEY)
    os.execv(ENTRYPOINT, [ENTRYPOINT, *sys.argv[1:]])


if __name__ == "__main__":
    main()
