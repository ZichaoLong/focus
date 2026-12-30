import argparse
from unittest.mock import Mock, patch

import pytest

from bot.runtime_admin.cli_inputs import build_runtime_admin_parser
from bot.runtime_admin.web_tokens import run_web_token
from bot.service_control_plane import ServiceControlOutcomeUnknownError
from bot.stores.web_token_store import WebTokenStore


def parse(*extra: str) -> argparse.Namespace:
    return build_runtime_admin_parser().parse_args(
        ["web", "token", "create", "--name", "Alice", *extra]
    )


@pytest.mark.parametrize(
    ("extra", "seconds"),
    [
        ([], 30 * 86400),
        (["--ttl", "90d"], 90 * 86400),
        (["--ttl", "2h"], 7200),
        (["--ttl", "15m"], 900),
        (["--ttl", "60s"], 60),
        (["--no-expiry"], None),
    ],
)
def test_local_generation_sends_only_verifier_to_the_service(tmp_path, capsys, extra, seconds):
    store = WebTokenStore(tmp_path)

    def serve(data_dir, method, params, **kwargs):
        assert data_dir == tmp_path
        assert method == "web/token/create"
        assert set(params) == {"name", "verifier", "ttl_seconds"}
        assert params["ttl_seconds"] == seconds
        return {"endpoint": "http://[::1]:8000", "token": store.create(**params)}

    with patch("bot.runtime_admin.web_tokens.control_request", side_effect=serve) as request:
        assert run_web_token(parse(*extra), tmp_path) == 0
    out = capsys.readouterr().out
    secret = out.split("http://[::1]:8000/#token=")[1].strip()
    assert secret not in str(request.call_args)
    assert request.call_args.args[2]["verifier"] not in out
    assert store.redeem(secret) is not None


@pytest.mark.parametrize(
    "extra",
    [
        ["--ttl", "-3d"],
        ["--ttl", "0s"],
        ["--ttl", "30"],
        ["--ttl", "1.5d"],
        ["--name", " "],
        ["--name", "A\nB"],
        ["--ttl", "30d", "--no-expiry"],
    ],
)
def test_invalid_create_never_sends_a_request(tmp_path, extra):
    with patch("bot.runtime_admin.web_tokens.control_request") as request:
        with pytest.raises((ValueError, SystemExit)):
            run_web_token(parse(*extra), tmp_path)
        request.assert_not_called()


def test_create_does_not_render_or_retry_an_uncertain_response(tmp_path, capsys):
    for result in ({}, {"endpoint": "https://proxy.invalid"}, None):
        request = Mock(return_value=result)
        with patch("bot.runtime_admin.web_tokens.control_request", request):
            with pytest.raises(ServiceControlOutcomeUnknownError, match="wt_"):
                run_web_token(parse(), tmp_path)
        assert not capsys.readouterr().out
        assert request.call_count == 1
