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
"""Keep Tenhou local and read Mahjong Soul games through the hosted link service."""

from asyncio import sleep, to_thread
from http.client import HTTPException, HTTPMessage
import json
import math
from random import random
import secrets
from time import monotonic
import urllib.error
import urllib.request

from fastapi import Request, Response
from fastapi.responses import JSONResponse

from miai.riichi.analysis_routes import read_tenhou
from miai.riichi.human import HEADERS
from miai.riichi.log_transport import majsoul_url
from miai.riichi.wire import ProofOfWork
from miai.server.errors import PlayerError
from miai.server.proof import proof_input

PROTOCOL_WAIT = 30
PROTOCOL_RETRY = 1
RECEIPT = "X-miai-receipt"


async def solve(proof: ProofOfWork, nonce: str) -> str:
    modulus, steps, ts = proof["modulus"], proof["steps"], proof["now"]
    n = int(modulus, 16)
    y = proof_input(modulus, ts, nonce, "")
    # Python's modular pow holds the GIL. Yield between batches so live tables keep running.
    batch = 1024
    for start in range(0, steps, batch):
        y = pow(y, 1 << min(batch, steps - start), n)
        await sleep(0)
    return f"v1.{steps}.{ts}.{nonce}..{y:x}"


def exchange(request: urllib.request.Request) -> tuple[int, HTTPMessage, bytes]:
    try:
        response = urllib.request.urlopen(request, timeout = 10)
    except urllib.error.HTTPError as refusal:
        response = refusal
    with response:
        return response.status, response.headers, response.read()


async def request_json(request: urllib.request.Request, *, proof: ProofOfWork | None) -> tuple[int, dict]:
    """Match requestJson in ui/src/api.ts. Each 202 starts a new wait window."""
    receipt = request.has_header(RECEIPT)
    deadline = None
    while True:
        if proof is not None:
            request.add_header(HEADERS["pow"], await solve(proof, secrets.token_hex(16)))
        try:
            status, headers, payload = await to_thread(exchange, request)
        except (OSError, HTTPException):
            if not receipt:
                raise
            if deadline is None:
                deadline = monotonic() + PROTOCOL_WAIT
            if monotonic() + PROTOCOL_RETRY >= deadline:
                raise
            await sleep(PROTOCOL_RETRY)
            continue

        # Only an explicit handover guarantees the POST was never handled.
        if status == 503 and headers.get("X-Miai-Retry") == "handover":
            seconds = headers.get("Retry-After", "")
            if not seconds.isascii() or not seconds.isdigit():
                break
            retry = float(seconds)
            if not math.isfinite(retry):
                break
        elif receipt and status in (502, 503, 504) and "X-Miai-Protocol" not in headers:
            retry = PROTOCOL_RETRY
        else:
            break
        if deadline is None:
            deadline = monotonic() + PROTOCOL_WAIT
        remaining = deadline - monotonic()
        delay = retry + random() * .5
        if delay >= remaining:
            if remaining > 0:
                await sleep(remaining)
            break
        await sleep(delay)
    return status, json.loads(payload)


async def read_link(request: Request, text: str, *, origin: str) -> Response:
    if majsoul_url(text) is None:
        return await read_tenhou(request, text)

    try:
        status, features = await request_json(urllib.request.Request(origin + "/api/human-check"), proof = None)
        if status != 200:
            return JSONResponse(features, status_code = status)
        proof = features["proof_of_work"]
        if proof is None:
            raise ValueError("Hosted link reading requires proof of work")
        post = urllib.request.Request(origin + "/api/logs", data = json.dumps(dict(link = text)).encode(),
                                      headers = {"Content-Type": "application/json"})
        status, body = await request_json(post, proof = proof)
        while status == 202:
            await sleep(.1)
            poll = urllib.request.Request(origin + "/api/commands", headers = {RECEIPT: body["receipt"]})
            status, body = await request_json(poll, proof = None)
    except (OSError, HTTPException, ValueError, KeyError, TypeError):
        raise PlayerError("log_fetch_failed", "The Mahjong Soul game could not be read. Try again.") from None
    if status == 200:
        await to_thread(request.app.state.gateway.logs.put, body["log"])
    return JSONResponse(body, status_code = status)
