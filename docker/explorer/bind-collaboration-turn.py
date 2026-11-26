"""Expose the stock durable gateway admission identity to local tools only."""

from pathlib import Path


source = Path("/opt/hermes/gateway/session_ingress.py")
contents = source.read_text(encoding="utf-8")
anchor = "                api_execution.set(prepared)\n"
binding = """                api_turn = row['payload'].get('api_turn_v1', {})
                if row['principal_id'] == 'api' and api_turn.get('run_owner_scope'):
                    prepared['demo_collaboration_turn'] = (row['target_session_id'], row['request_id'])
"""
if contents.count(anchor) != 1:
    raise RuntimeError("Cannot find the pinned Hermes v0.22.7 API execution binding")
source.write_text(contents.replace(anchor, binding + anchor), encoding="utf-8")
