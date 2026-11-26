"""Add the demo's optional Codex route without saving its access token."""

import os
from pathlib import Path
import re


SECRET_PATH = Path("/run/secrets/aor_codex_access_token")
TOKEN_ENV = "AOR_CODEX_ACCESS_TOKEN"
ALIAS = "codex-luna"
PROVIDER = f"custom:{ALIAS}"
MODEL = "gpt-6-luna"
BASE_URL = "https://chatgpt.com/backend-api/codex"


def load_access_token():
    if not SECRET_PATH.is_file():
        os.environ.pop(TOKEN_ENV, None)
        return False
    token = SECRET_PATH.read_text(encoding="ascii").strip()
    if len(token) > 16384 or not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}", token):
        raise ValueError("The optional Codex access token is invalid")
    os.environ[TOKEN_ENV] = token
    return True


def configure_codex_luna(config, enabled):
    """Install or remove the reserved route, preserving other configured fallbacks."""
    changed = False
    # Hermes can migrate a legacy custom_providers entry into the providers map.
    # Remove only our generated entry before reapplying the overlay state.
    registered = config.get("providers")
    if isinstance(registered, dict):
        remaining = {key: item for key, item in registered.items() if not (
            isinstance(item, dict) and item.get("key_env") == TOKEN_ENV and
            (key == ALIAS or item.get("name") == ALIAS))}
        if remaining != registered:
            config["providers"] = remaining
            changed = True

    providers = config.get("custom_providers")
    providers = providers if isinstance(providers, list) else []
    remaining_providers = [item for item in providers if not isinstance(item, dict) or item.get("name") != ALIAS]
    if enabled:
        remaining_providers.append({"name": ALIAS, "base_url": BASE_URL,
                                    "model": MODEL, "key_env": TOKEN_ENV, "api_mode": "codex_responses"})
    if remaining_providers != providers:
        config["custom_providers"] = remaining_providers
        changed = True

    fallbacks = config.get("fallback_providers")
    if isinstance(fallbacks, dict):
        fallbacks = [fallbacks]
    elif not isinstance(fallbacks, list):
        fallbacks = []
    remaining_fallbacks = [item for item in fallbacks if not isinstance(item, dict) or item.get("provider") != PROVIDER]
    if enabled:
        remaining_fallbacks.insert(0, {"provider": PROVIDER, "model": MODEL})
    if remaining_fallbacks != fallbacks:
        config["fallback_providers"] = remaining_fallbacks
        changed = True
    return changed
