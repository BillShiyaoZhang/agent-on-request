"""Set up an independent Hermes conversation profile for one owner role."""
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

HOME = Path("/opt/data")
SEED = Path("/workspace/seed")
KEY = Path("/run/demo-gateway-auth/key")
ENTRYPOINT = "/opt/hermes/docker/entrypoint-dispatch.sh"
EXPLORER_FILES = Path("/opt/demo-explorer")
COLLABORATION = "agent-collaboration"
PREVIOUS_SKILLS = {
    "workspace-evidence": {"f28696a8da6e79c5f0b050104409fa33e2ce3b2ba3f9be586e9e2ca67b5a115b",
                           "65710666ff42450c83aa7a09402270a2bb0e3d401a37b3f2abfa9680940df2c0"},
    COLLABORATION: {"65b7bcc2b47c587fedcb2da7f811fb618d8157562e79c13707c524a3cfd27289"},
}


def private_file(path, owner):
    if os.geteuid() == 0:
        os.chown(path, owner.pw_uid, owner.pw_gid)
    os.chmod(path, 0o600)


def initialize_skills(role, owner):
    manifest = json.loads((SEED / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("role") != role:
        raise ValueError("The explorer must use its owner's workspace seed")
    folder = HOME / "skills" / "research"
    folder.mkdir(parents=True, exist_ok=True)
    for relative, record in manifest["files"].items():
        match = re.fullmatch(r"skills/([a-z0-9-]+)/SKILL\.md", relative)
        if not match:
            continue
        source = (SEED / relative).read_bytes()
        if hashlib.sha256(source).hexdigest() != record.get("sha256"):
            raise ValueError("Explorer skill differs from its role manifest")
        destination = folder / match[1] / "SKILL.md"
        destination.parent.mkdir(exist_ok=True)
        if not destination.exists():
            destination.write_bytes(source)
            private_file(destination, owner)
    for name, previous_hashes in PREVIOUS_SKILLS.items():
        extra = folder / name / "SKILL.md"
        extra.parent.mkdir(exist_ok=True)
        if extra.is_symlink() or extra.parent.is_symlink():
            raise ValueError("Unexpected explorer skill path")
        if not extra.exists() or hashlib.sha256(extra.read_bytes()).hexdigest() in previous_hashes:
            extra.write_bytes((EXPLORER_FILES / role.lower() / f"{name}.md").read_bytes())
            private_file(extra, owner)


def configure_collaboration(config, owner):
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

    changed = False
    for section, key in (("plugins", "enabled"), ("platform_toolsets", "api_server"),
                         ("known_plugin_toolsets", "api_server"), ("skills", "auto_load")):
        items = config.setdefault(section, {}).setdefault(key, [])
        if COLLABORATION not in items:
            items.append(COLLABORATION)
            changed = True
    return changed


def configure(role, key, owner):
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
            "platform_toolsets": {"api_server": ["todo", "skills", "web", "vision"]},
            "known_builtin_toolsets": {"api_server": [name for name, *_ in CONFIGURABLE_TOOLSETS]},
            "plugins": {"enabled": []}, "mcp_servers": {}, "fallback_providers": [],
            "memory": {"memory_enabled": False, "user_profile_enabled": False},
            "skills": {"write_approval": True, "auto_load": ["workspace-evidence"], "inline_shell": False},
            "agent": {"api_max_retries": 1, "background_review": {"enabled": False}},
        })
    initialize_skills(role, owner)
    collaboration_changed = configure_collaboration(saved, owner)
    if is_new_profile or collaboration_changed:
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
    os.setegid(owner.pw_gid)
    os.seteuid(owner.pw_uid)
    try:
        gateway_key = configure(role, key, owner)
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
