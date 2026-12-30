import json
import os
import stat
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest

from bot.stores.web_token_store import WebTokenStore
from bot.web_token_contract import new_web_token, web_token_id, web_token_verifier


def test_private_independent_credentials_survive_restart_and_revocation(tmp_path):
    store = WebTokenStore(tmp_path)
    token = new_web_token()
    verifier = web_token_verifier(token)
    with patch("bot.stores.web_token_store.time.time", return_value=100):
        summary = store.create(name="Alice", verifier=verifier, ttl_seconds=None)
    assert summary == {
        "id": web_token_id(verifier),
        "name": "Alice",
        "status": "active",
        "created_at": 100,
        "expires_at": None,
        "last_used_at": None,
    }
    path = tmp_path / "web_tokens.json"
    assert token not in path.read_text(encoding="utf-8")
    if os.name != "nt":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    restarted = WebTokenStore(tmp_path)
    assert restarted.redeem(new_web_token()) is None
    assert restarted.redeem(token).name == "Alice"
    assert restarted.redeem(token).token_id == summary["id"]
    assert store.summaries()[0]["last_used_at"] is not None
    assert verifier not in str(store.summaries())
    other = tmp_path / "other"
    other.mkdir()
    assert WebTokenStore(other).redeem(token) is None
    store.revoke(summary["id"])
    store.revoke(summary["id"])
    assert WebTokenStore(tmp_path).redeem(token) is None
    assert restarted.summaries()[0]["status"] == "revoked"
    with pytest.raises(ValueError):
        restarted.create(name="other", verifier=verifier, ttl_seconds=None)


def test_concurrent_writers_preserve_all_credentials(tmp_path):
    tokens = [new_web_token() for _ in range(12)]

    def create(token):
        return WebTokenStore(tmp_path).create(
            name="same label", verifier=web_token_verifier(token), ttl_seconds=3600
        )["id"]

    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = set(pool.map(create, tokens))
    assert len(ids) == len(tokens)
    assert {s["id"] for s in WebTokenStore(tmp_path).summaries()} == ids


def test_expiry_is_absolute_and_failed_commit_does_not_grant_login(tmp_path):
    store = WebTokenStore(tmp_path)
    token = new_web_token()
    with patch("bot.stores.web_token_store.time.time", return_value=100):
        store.create(name="test", verifier=web_token_verifier(token), ttl_seconds=30)
        with patch("bot.stores.web_token_store.write_versioned_records", side_effect=OSError):
            with pytest.raises(OSError):
                store.redeem(token)
        assert store.summaries()[0]["last_used_at"] is None
    with patch("bot.stores.web_token_store.time.time", return_value=129):
        assert store.redeem(token).expires_at == 130
    with patch("bot.stores.web_token_store.time.time", return_value=130):
        assert store.redeem(token) is None
        assert store.summaries()[0]["status"] == "expired"


def test_corrupt_storage_is_never_treated_as_an_empty_or_live_store(tmp_path):
    store = WebTokenStore(tmp_path)
    token = new_web_token()
    verifier = web_token_verifier(token)
    store.create(name="test", verifier=verifier, ttl_seconds=300)
    path = tmp_path / "web_tokens.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    ((token_id, row),) = payload["records"].items()

    def malformed(entry):
        return json.dumps({"schema_version": 1, "records": {token_id: entry}})

    for broken in (
        "",
        "{}",
        "null",
        "[]",
        "not-json",
        malformed(row).replace('"revoked_at": null', '"revoked_at": 1, "revoked_at": null'),
        malformed({**row, "expires_at": float("nan")}),
        malformed({**row, "verifier": "0" * 64}),
        malformed({k: v for k, v in row.items() if k != "revoked_at"}),
    ):
        path.write_text(broken, encoding="utf-8")
        with pytest.raises(ValueError):
            store.redeem(token)
        with pytest.raises(ValueError):
            store.create(
                name="another", verifier=web_token_verifier(new_web_token()), ttl_seconds=None
            )
        assert path.read_text(encoding="utf-8") == broken


@pytest.mark.skipif(os.name == "nt", reason="Windows may not permit symlinks")
def test_store_rejects_symlink_before_read_or_replace(tmp_path):
    other = tmp_path / "other"
    other.write_text("unchanged", encoding="utf-8")
    (tmp_path / "web_tokens.json").symlink_to(other)
    with pytest.raises(ValueError):
        WebTokenStore(tmp_path).create(
            name="test", verifier=web_token_verifier(new_web_token()), ttl_seconds=60
        )
    assert other.read_text(encoding="utf-8") == "unchanged"
