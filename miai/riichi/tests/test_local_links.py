# SPDX-License-Identifier: CPAL-1.0
#
# The contents of this file are subject to the Common Public Attribution License Version
# 1.0 (the “License”); you may not use this file except in compliance with the License.
# You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
# been added to cover use of software over a computer network and provide for limited
# attribution for the Original Developer. In addition, Exhibit A has been modified to be
# consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
# WARRANTY OF ANY KIND, either express or implied. See the License for the specific
# language governing rights and limitations under the License.
# The Original Code is Miai Riichi Viewer.
# The Initial Developer of the Original Code is nanomena.
# All portions of the code written by nanomena are Copyright (c) 2026 nanomena. All Rights
# Reserved.
"""The local reader calls only the fixed hosted API, including for receipt reads."""

import asyncio
from copy import deepcopy
from http.client import HTTPMessage
import io
from itertools import count
import json
from types import SimpleNamespace
import urllib.error

import pytest
from starlette.applications import Starlette
from starlette.requests import Request

from miai.riichi.action_examples import sanma_record
from miai.riichi.game_logs import GameLogs
from miai.riichi.local import links
from miai.riichi.local.packages import settings
from miai.riichi.review_requests import game_id
from miai.server.errors import PlayerError
from miai.server.proof import proof_input

LINK = "https://game.maj-soul.com/1/?paipu=261219-12345678-1234-1234-1234-123456789abc"
NONCE = "01" * 16
PARAMS = dict(modulus = "2c95", steps = 1100, now = 1797706200000)
ANSWER = dict(log = sanma_record(), seat = 2)
PENDING = (202, dict(receipt = "private"))
HANDOVER = (503, b"Switching", {"x-miai-retry": "handover", "retry-after": "2"})


@pytest.fixture
def delays(monkeypatch):
    waits = []

    async def wait(seconds):
        if seconds:
            waits.append(seconds)

    monkeypatch.setattr(links, "sleep", wait)
    monkeypatch.setattr(links, "random", lambda: .5)
    monkeypatch.setattr(links, "monotonic", lambda: sum(waits))
    return waits


@pytest.fixture
def logs(tmp_path):
    return GameLogs(tmp_path / "games")


@pytest.fixture
def hosted(tmp_path, monkeypatch, delays, logs):
    app = Starlette()
    app.state.gateway = SimpleNamespace(logs = logs)
    origin = settings(tmp_path, tmp_path, "2612")["hosted_origin"]
    assert origin == "https://riichi.miai.moe"
    replies = [(200, dict(proof_of_work = PARAMS))]
    sent = []

    def serve(request, timeout):
        assert request.full_url == origin + request.selector
        sent.append(deepcopy(request))
        reply = replies.pop(0)
        if isinstance(reply, OSError):
            raise reply
        status, result, *extra = reply
        raw = io.BytesIO(result if isinstance(result, bytes) else json.dumps(result).encode())
        raw.headers = HTTPMessage()
        if extra:
            for name, value in extra[0].items():
                raw.headers[name] = value
        if status >= 400:
            raise urllib.error.HTTPError(request.full_url, status, "Refused", raw.headers, raw)
        raw.status = status
        return raw

    monkeypatch.setattr(links.urllib.request, "urlopen", serve)
    nonces = count(1)
    monkeypatch.setattr(links.secrets, "token_hex", lambda n: bytes([next(nonces)]).hex() * n)

    def read(text):
        request = Request({"type": "http", "app": app})
        return asyncio.run(links.read_link(request, text, origin = origin))

    return read, replies, sent


@pytest.mark.parametrize("pending", [False, True])
def test_read_game(hosted, pending, logs):
    read, replies, sent = hosted
    if pending:
        replies.extend([PENDING] * 2)
    replies.append((200, ANSWER))
    result = read(LINK)
    assert result.status_code == 200 and json.loads(result.body) == ANSWER
    saved = logs.directory / f'{game_id(ANSWER["log"])}.json'
    assert json.loads(saved.read_bytes()) == ANSWER["log"]
    assert [(r.get_method(), r.selector) for r in sent[:2]] == [
        ("GET", "/api/human-check"), ("POST", "/api/logs")]
    assert json.loads(sent[1].data) == dict(link = LINK)
    n, ts, steps = PARAMS["modulus"], PARAMS["now"], PARAMS["steps"]
    y = pow(proof_input(n, ts, NONCE, ""), 1 << steps, int(n, 16))
    assert sent[1].get_header("X-proof-of-work") == f"v1.{steps}.{ts}.{NONCE}..{y:x}"
    assert len(sent) == (4 if pending else 2)
    for request in sent[2:]:
        assert request.get_method() == "GET" and request.selector == "/api/commands"
        assert request.get_header("X-miai-receipt") == "private"
        assert not request.has_header("X-proof-of-work")


@pytest.mark.parametrize("status,code", [(429, "link_limit"), (403, "human_check_failed"), (503, "log_fetch_busy")])
def test_preserve_refusals(hosted, status, code, logs):
    read, replies, sent = hosted
    body = dict(detail = dict(code = code, message = "Refused", params = {}))
    if status == 503:
        replies.append(PENDING)
    replies.append((status, body, {"x-miai-protocol": "current"}))
    result = read(LINK)
    assert result.status_code == status and json.loads(result.body) == body
    assert not list(logs.directory.iterdir())


def test_library_write_failure_propagates(hosted, logs, monkeypatch):
    read, replies, sent = hosted
    replies.append((200, ANSWER))

    def full(log):
        raise OSError("library full")

    monkeypatch.setattr(logs, "put", full)
    with pytest.raises(OSError, match = "library full"):
        read(LINK)


def test_post_handover_uses_a_fresh_proof(hosted, delays):
    read, replies, sent = hosted
    replies.extend([HANDOVER, (200, ANSWER)])
    assert json.loads(read(LINK).body) == ANSWER
    assert delays == [2.25]
    assert [r.get_method() for r in sent] == ["GET", "POST", "POST"]
    assert sent[1].data == sent[2].data
    assert [r.get_header("X-proof-of-work").split(".")[3] for r in sent[1:]] == [NONCE, "02" * 16]


def test_receipt_retries_only_the_read(hosted, delays):
    read, replies, sent = hosted
    replies.extend([PENDING, HANDOVER, (502, b"Bad Gateway"), (503, b"Unavailable"),
                    (504, b"Timeout"), urllib.error.URLError("offline"), (200, ANSWER)])
    assert json.loads(read(LINK).body) == ANSWER
    assert delays == [.1, 2.25, 1.25, 1.25, 1.25, 1]
    assert [r.get_method() for r in sent] == ["GET", "POST"] + ["GET"] * 6
    assert all(r.selector == "/api/commands" and r.get_header("X-miai-receipt") == "private" for r in sent[2:])


def test_receipt_wait_resets_on_acceptance(hosted, delays):
    read, replies, sent = hosted
    refusal = (503, dict(detail = "Switching"), {"X-Miai-Retry": "handover", "Retry-After": "20"})
    replies.extend([PENDING, refusal, PENDING, refusal, refusal])
    result = read(LINK)
    assert result.status_code == 503 and json.loads(result.body) == refusal[1]
    assert delays == pytest.approx([.1, 20.25, .1, 20.25, 9.75])


def test_lost_receipt_uses_the_remaining_handover_window(hosted, delays):
    read, replies, sent = hosted
    replies.extend([PENDING, (503, b"", {"X-Miai-Retry": "handover", "Retry-After": "29"}),
                    urllib.error.URLError("offline")])
    with pytest.raises(PlayerError) as error:
        read(LINK)
    assert error.value.code == "log_fetch_failed"
    assert delays == [.1, 29.25]


@pytest.mark.parametrize("headers", [{}, {"X-Miai-Retry": "handover"},
                                     {"X-Miai-Retry": "handover", "Retry-After": "1.5"}])
def test_post_requires_explicit_handover_and_retry_after(hosted, delays, headers):
    read, replies, sent = hosted
    replies.append((503, dict(detail = "Unavailable"), headers))
    assert read(LINK).status_code == 503
    assert not delays and len(sent) == 2


def test_lost_post_is_never_repeated(hosted, delays):
    read, replies, sent = hosted
    replies.append(urllib.error.URLError("offline"))
    with pytest.raises(PlayerError) as error:
        read(LINK)
    assert error.value.code == "log_fetch_failed"
    assert not delays and len(sent) == 2


def test_missing_hosted_proof_parameters_stop_before_post(hosted):
    read, replies, sent = hosted
    replies[0] = (200, dict(proof_of_work = None))
    with pytest.raises(PlayerError) as error:
        read(LINK)
    assert error.value.code == "log_fetch_failed"
    assert [r.selector for r in sent] == ["/api/human-check"]


def test_unreachable_and_local_tenhou(hosted, monkeypatch):
    read, replies, sent = hosted

    def offline(request, timeout):
        raise urllib.error.URLError("offline")

    async def tenhou(request, text):
        return text

    monkeypatch.setattr(links, "read_tenhou", tenhou)
    link = "https://tenhou.net/0/?log=2026103117gm-0009-1943-75210da3"
    assert read(link) == link and not sent
    monkeypatch.setattr(links.urllib.request, "urlopen", offline)
    with pytest.raises(PlayerError) as error:
        read(LINK)
    assert error.value.code == "log_fetch_failed"
