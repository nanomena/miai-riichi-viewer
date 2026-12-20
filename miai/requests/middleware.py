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
"""Pure ASGI capture: preserve streaming, retain bounded bytes, never write disk."""

from __future__ import annotations

import time
from urllib.parse import parse_qs

from miai.requests.fields import ERROR_CAP, HEADERS, REQUEST_CAP, project, route_for
from miai.requests.record import LOCAL, REQUEST_ID, SCHEMA, build_app_record
from miai.requests.sender import RequestLogSender

_HEADER_NAMES = {name.encode("ascii"): name for name in HEADERS}


def scope_facts(scope: dict) -> dict:
    return scope.setdefault("state", {}).setdefault("request_log", {})


def facts(request) -> dict:
    """Server-owned facts of this request or socket, collected in its ASGI scope."""

    return scope_facts(request.scope)


class RequestLogMiddleware:
    def __init__(self, app, *, service: str, sender: RequestLogSender, monotonic = time.monotonic) -> None:
        self.app, self.service, self.sender, self.monotonic = app, service, sender, monotonic

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        method = "WS" if scope["type"] == "websocket" else scope["method"]
        entry = route_for(self.service, method, scope["path"])
        if not entry.logged:
            await self.app(scope, receive, send)
            return
        headers = {}
        for key, value in scope.get("headers", []):
            name = _HEADER_NAMES.get(key.lower())
            if name is not None:
                headers[name] = value.decode("latin1")
        supplied_id = headers.get("x-request-id", "")
        via_nginx = REQUEST_ID.fullmatch(supplied_id) is not None
        request_id = supplied_id if via_nginx else self.sender.request_id()
        noted = scope_facts(scope)
        noted["request_id"] = request_id
        args_kept = {}
        if entry.args:
            query = parse_qs(scope.get("query_string", b"").decode("utf-8", errors = "replace"))
            args_kept = {key: query[key] for key in entry.args if key in query}
        started = self.monotonic()
        if scope["type"] == "websocket":
            await self._websocket(scope, receive, send, entry, noted, request_id, started, headers, via_nginx)
            return
        request_body, response_body = [], []
        request_bytes, response_bytes = 0, 0
        status, cap = None, entry.response_cap

        async def receiving():
            nonlocal request_bytes
            message = await receive()
            if message["type"] == "http.request":
                body = message.get("body", b"")
                request_bytes += len(body)
                if body and request_bytes <= REQUEST_CAP:
                    request_body.append(body)
            return message

        async def sending(message):
            nonlocal status, cap, response_bytes
            if message["type"] == "http.response.start":
                status = message["status"]
                cap = max(entry.response_cap, ERROR_CAP) if status >= 400 else entry.response_cap
                message = dict(message, headers = [(key, value) for key, value in message.get("headers", [])
                                                   if key.lower() != b"x-request-id"] + [(b"x-request-id", request_id.encode("ascii"))])
            elif message["type"] == "http.response.body":
                body = message.get("body", b"")
                remaining = cap - response_bytes
                response_bytes += len(body)
                if body and remaining > 0:
                    response_body.append(body[:remaining])
            await send(message)

        try:
            await self.app(scope, receiving, sending)
        finally:
            record = build_app_record(service = self.service, entry = entry, path = scope["path"], headers = headers,
                                      request_id = request_id, via_nginx = via_nginx, status = status, now = self.sender.clock(),
                                      handler_s = self.monotonic() - started, facts = noted, args_kept = args_kept)
            record.update(request_bytes = request_bytes, request_over_cap = request_bytes > REQUEST_CAP, response_bytes = response_bytes,
                          response_over_cap = response_bytes > cap)
            # ASGI bodies are immutable bytes. Joining one chunk returns it without a copy; streamed bodies join once.
            self.sender.send(record, b"" if request_bytes > REQUEST_CAP else b"".join(request_body), b"".join(response_body))

    async def _websocket(self, scope, receive, send, entry, noted, request_id, started, headers, via_nginx) -> None:
        counts = dict(messages_in = 0, messages_out = 0)
        close_code, closed_by, opened = 1006, "server", False

        def emit(event):
            record = dict(v = SCHEMA, t = round(self.sender.clock(), 3), kind = "ws", service = self.service,
                          request_id = request_id, method = "WS", path = scope["path"], route = entry.path, event = event,
                          room = scope.get("path_params", {}).get("code"),
                          address = LOCAL, ua = headers.get("user-agent", ""), via_nginx = via_nginx,
                          duration_s = round(self.monotonic() - started, 6), close_code = close_code, closed_by = closed_by, **counts)
            record.update(project(noted, ("seat", "protocol", "error_code")))
            self.sender.send(record)

        async def receiving():
            nonlocal close_code, closed_by
            message = await receive()
            if message["type"] == "websocket.receive":
                counts["messages_in"] += 1
            elif message["type"] == "websocket.disconnect":
                close_code, closed_by = message.get("code", 1000), "client"
            return message

        async def sending(message):
            nonlocal close_code, closed_by, opened
            if noted.get("accepted") and not opened:
                opened = True
                emit("open")
            if message["type"] == "websocket.send":
                counts["messages_out"] += 1
            elif message["type"] == "websocket.close":
                close_code, closed_by = message.get("code", 1000), "server"
            await send(message)

        try:
            await self.app(scope, receiving, sending)
        finally:
            if not opened:
                emit("refused")
            emit("close")
