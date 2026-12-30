"""Shared validation for instance-local Web collaborator credentials."""

from __future__ import annotations

import hashlib
import re
import secrets

WEB_TOKEN_PREFIX = "fwt1."


def new_web_token() -> str:
    # The dot disambiguates this namespace from every base64url bootstrap.
    return WEB_TOKEN_PREFIX + secrets.token_urlsafe(32)


def web_token_verifier(token: str) -> str:
    if (
        not token.startswith(WEB_TOKEN_PREFIX)
        or re.fullmatch(r"[A-Za-z0-9_-]{43}", token[len(WEB_TOKEN_PREFIX) :]) is None
    ):
        raise ValueError("Invalid Focus Web token.")
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def web_token_id(verifier: str) -> str:
    if type(verifier) is not str or re.fullmatch(r"[a-f0-9]{64}", verifier) is None:
        raise ValueError("Invalid Focus Web token verifier.")
    return "wt_" + verifier[:20]


def validate_web_token_id(value: str) -> str:
    if type(value) is not str or re.fullmatch(r"wt_[a-f0-9]{20}", value) is None:
        raise ValueError("请指定 web token list 中的完整 ID。")
    return value


def validate_web_token_name(name: str) -> str:
    if (
        type(name) is not str
        or not 1 <= len(name) <= 128
        or name != name.strip()
        or not name.isprintable()
    ):
        raise ValueError("Token 备注需要 1 到 128 个可打印字符，首尾不能有空格。")
    return name


def validate_web_token_ttl(seconds: int | None) -> int | None:
    if seconds is not None and (type(seconds) is not int or not 1 <= seconds <= 36500 * 86400):
        raise ValueError("Token 有效期须在 1 秒至 36500 天之间。永久有效请用 --no-expiry。")
    return seconds
