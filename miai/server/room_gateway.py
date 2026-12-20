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
"""Stateless WebSocket and room-metadata gateway backed by SQLite and RoomBus.

Holds zero authoritative game state in process memory: authentication, room metadata,
and per-seat views are read from :class:`miai.server.room_store.RoomStore`, player
moves are forwarded to the game's table worker via :class:`GatewayAdapter`, and live
updates arrive as lightweight ``{code, seq}`` notifications over :class:`RoomBus`.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
import json
import logging
import secrets
from typing import Any, AsyncContextManager, AsyncIterator, Awaitable, Callable, Mapping, Optional, Protocol

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import TypeAdapter, ValidationError
from starlette.websockets import WebSocketState

from miai.requests.middleware import facts
from miai.requests.sender import RequestLogSender
from miai.server.bot import BotIdentity
from miai.server.broker.commands import install_commands
from miai.server.errors import (
    MoveRefusalCode,
    PlayerError,
    RefusalCode,
    install_error_handlers,
    page_fault_recorder,
    player_http_error,
)
from miai.server.faults import Faults, place_of
from miai.server.protocol import PageProtocol, PageRouter, identity_for
from miai.server.room_bus import RoomBus, RoomEvent
from miai.server.room_store import RoomStore
from miai.server.wire import Hello, MoveRefusal, OutdatedRefusal, Pong, Refusal

log = logging.getLogger("miai.server.room_gateway")

# How long the server waits on one client: for its hello after the upgrade,
# and for one state message to go out. A socket that cannot take a message in
# that time is not reading (a suspended phone, a half-dead connection), and a
# room must not wait on it.
CLIENT_WAIT_SECONDS = 10.0
PONG: Pong = {"type": "pong"}
HELLO: TypeAdapter[Hello] = TypeAdapter(Hello)


def random_seed() -> int:
    return secrets.randbits(31)


def refusal(code: RefusalCode, message: str) -> Refusal:
    """A coded socket refusal; the page shows the code in the player's language."""
    return {"type": "error", "code": code, "message": message, "params": {}}


def move_refusal(code: MoveRefusalCode, message: str, decision_key: str, submission: str) -> MoveRefusal:
    """A move the table did not take, naming the decision it answered so the page drops exactly that move."""
    return {"type": "error", "code": code, "message": message, "params": {}, "decision_key": decision_key, "submission": submission}


def _names_protocol(text: str, protocol: str) -> bool:
    """Whether a socket's first message names this contract. It is read before the message is parsed with the
    contract's types: a page of another contract may say hello in another shape, and must still be told to reload."""
    try:
        first = json.loads(text)
    except ValueError:
        return False
    return isinstance(first, dict) and first.get("protocol") == protocol


@dataclass
class GatewayConnection:
    websocket: WebSocket
    code: str
    seat: str
    token: str
    revision: int = 0
    ready: bool = False
    submitted: dict[str, str] = field(default_factory = dict)
    dropped: bool = False
    lock: asyncio.Lock = field(default_factory = asyncio.Lock)


class GatewayAdapter(Protocol):
    """Game-specific hooks for a stateless room gateway."""

    inbound: Any
    outbound: Any
    room_answer: Any
    bot_identity: BotIdentity

    async def submit_action(
        self,
        code: str,
        seat: str,
        action: Any,
        decision_key: str,
        *,
        token: str,
        submission: str,
        request_id: str,
    ) -> None:
        """Submit a move. Only the committed view advances the socket."""

    async def submit_extra(
        self,
        code: str,
        seat: str,
        message: dict,
        *,
        token: str,
        request_id: str,
    ) -> None:
        """Submit a game-specific WebSocket message other than hello, ping, or action."""


class GatewayKit(Protocol):
    app: FastAPI
    adapter: GatewayAdapter
    send: Callable[[WebSocket, dict], Awaitable[None]]
    notify: Callable[[RoomEvent], Awaitable[None]]
    resync: Callable[[], Awaitable[None]]
    connected_counts: Callable[[], tuple[int, int]]

    def started(
        self,
        *,
        bus_factory: Callable[[], RoomBus | None] | None = None,
    ) -> AsyncContextManager[None]: ...


def build_room_gateway(
    *,
    title: str,
    service: str,
    request_log: RequestLogSender,
    store: RoomStore,
    adapter: GatewayAdapter,
    faults: Faults,
    client_label: Callable[[Mapping[str, str]], str],
    bus: RoomBus | None = None,
    state: object | None = None,
    state_attr: str | None = None,
) -> GatewayKit:
    """``client_label`` names the client of a seat's socket from its headers, as the host tells clients apart."""
    protocol = identity_for(service)
    inbound: TypeAdapter[Any] = TypeAdapter(adapter.inbound)
    outbound: TypeAdapter[Any] = TypeAdapter(adapter.outbound)
    app = FastAPI(title = title)
    install_commands(app, store.commands)
    install_error_handlers(app, record_fault = page_fault_recorder(faults))
    app.add_middleware(PageProtocol, protocol = protocol)
    app.state.request_service = service
    app.state.request_log = request_log
    if state_attr is not None:
        setattr(app.state, state_attr, state)

    app.add_middleware(
        CORSMiddleware,
        allow_origins = ["*"],
        allow_methods = ["*"],
        allow_headers = ["*"],
    )

    @app.get("/api/bot")
    async def get_bot() -> dict:
        return adapter.bot_identity.to_public_payload()

    connections_by_code: dict[str, list[GatewayConnection]] = defaultdict(list)

    def _all_connections() -> list[GatewayConnection]:
        return [conn for group in list(connections_by_code.values()) for conn in list(group)]

    def _drop_connection(conn: GatewayConnection) -> None:
        conn.dropped = True
        group = connections_by_code.get(conn.code)
        if group is not None:
            try:
                group.remove(conn)
            except ValueError:
                pass
            if not group:
                connections_by_code.pop(conn.code, None)

    async def _send(websocket: WebSocket, message: dict) -> None:
        try:
            data = outbound.dump_json(outbound.validate_python(message))
        except ValidationError as error:
            faults.record("table_message_failed", f"A {message['type']} message does not match its declaration: {error}", place = place_of(error))
            data = outbound.dump_json(refusal("internal_error", "The server could not send the table."))
        await websocket.send_text(data.decode())

    async def _finish_locked(conn: GatewayConnection) -> None:
        """Only the writer holding the connection lock can initiate a server close."""
        _drop_connection(conn)
        if conn.websocket.application_state == WebSocketState.CONNECTED:
            try:
                await conn.websocket.close()
            except WebSocketDisconnect:
                pass

    async def _safe_send(conn: GatewayConnection, payload: dict) -> bool:
        try:
            await asyncio.wait_for(_send(conn.websocket, payload), timeout = CLIENT_WAIT_SECONDS)
            return True
        except WebSocketDisconnect:
            _drop_connection(conn)
            return False
        except asyncio.TimeoutError:
            log.warning(
                "Dropped a socket for seat %s in room %s: a state message waited %.0f s to go out.",
                conn.seat, conn.code, CLIENT_WAIT_SECONDS,
            )
        except Exception as error:
            log.warning(
                "Dropped a socket for seat %s in room %s: a %s message could not go out (%s: %s).",
                conn.seat, conn.code, payload.get("type"), type(error).__name__, error,
            )
        await _finish_locked(conn)
        return False

    async def _gone_locked(conn: GatewayConnection) -> None:
        if await _safe_send(conn, refusal("room_not_found", f"Room {conn.code!r} not found.")):
            await _finish_locked(conn)

    async def _reply(conn: GatewayConnection, payload: dict) -> None:
        async with conn.lock:
            if not conn.dropped:
                await _safe_send(conn, payload)

    async def _push_connection(conn: GatewayConnection, *, force: bool = False) -> None:
        async with conn.lock:
            if conn.dropped:
                return
            resolved = await asyncio.to_thread(store.projection, conn.code, conn.token)
            if resolved is None:
                await _gone_locked(conn)
                return
            binding, frame = resolved
            if conn.seat != binding.seat:
                conn.submitted.clear()
                conn.seat = binding.seat
            if force or binding.revision > conn.revision:
                if not await _safe_send(conn, frame):
                    return
                conn.revision = binding.revision
                conn.ready = frame["ready"]
            # Suggestions are connection-local and valid only for the current decision.
            for id, key in list(conn.submitted.items()):
                if binding.decision_key != key:
                    conn.submitted.pop(id)
                    continue
                result = await asyncio.to_thread(store.commands.result, id)
                if result is None:
                    continue
                conn.submitted.pop(id)
                if "failure" in result or "unavailable" in result:
                    error = result.get("failure", {})
                    if "message" in error:
                        result = move_refusal(error["code"], error["message"], key, "")
                    else:
                        result = move_refusal("move_failed", "The server could not take that move.", key, "")
                if not await _safe_send(conn, result):
                    return

    async def _notify(event: RoomEvent) -> None:
        # A notice only prompts a reread, including a late deletion for a reused code.
        conns = list(connections_by_code.get(event.code, ()))
        if conns:
            await asyncio.gather(*(_push_connection(conn) for conn in conns), return_exceptions = True)

    async def _resync() -> None:
        conns = _all_connections()
        if conns:
            await asyncio.gather(*(_push_connection(conn) for conn in conns), return_exceptions = True)

    async def _act(conn: GatewayConnection, message: dict, *, request_id: str) -> None:
        decision_key = message["decision_key"]
        submission = message["submission"] if message["type"] == "action" else ""
        try:
            if message["type"] == "action":
                await adapter.submit_action(
                    conn.code, conn.seat, message["action"], decision_key, token = conn.token,
                    submission = submission, request_id = request_id,
                )
            else:
                conn.submitted[request_id] = decision_key
                await adapter.submit_extra(conn.code, conn.seat, message, token = conn.token, request_id = request_id)
        except PlayerError as refused:
            conn.submitted.pop(request_id, None)
            if refused.code == "room_not_found":
                async with conn.lock:
                    if not conn.dropped:
                        await _gone_locked(conn)
                return
            await _push_connection(conn, force = True)
            await _reply(conn, move_refusal(refused.code, refused.message, decision_key, submission))
        except Exception as error:
            conn.submitted.pop(request_id, None)
            log.exception("Room %s: a move failed on the server.", conn.code)
            faults.record("table_move_failed", f"Room {conn.code}: {type(error).__name__}: {error}", place = place_of(error))
            await _push_connection(conn, force = True)
            await _reply(conn, move_refusal("move_failed", "The server could not take that move.", decision_key, submission))

    page = PageRouter()

    @page.get("/api/rooms/{code}", response_model = adapter.room_answer)
    async def get_room(code: str, request: Request):
        normalized = code.strip().upper()
        room = await asyncio.to_thread(store.get, normalized)
        if room is None:
            raise player_http_error(404, "room_not_found", f"Room {code!r} not found.")
        facts(request).setdefault("refs", {})["room"] = room.code
        return {
            "ready": room.last_seq > 0,
            "room": room.meta,
        }

    app.include_router(page)

    @app.websocket("/ws/rooms/{code}")
    async def ws_room(websocket: WebSocket, code: str) -> None:
        await websocket.accept()
        normalized = code.strip().upper()
        room = await asyncio.to_thread(store.get, normalized)
        if room is None or room.state == "closed":
            facts(websocket)["error_code"] = "room_not_found"
            await _send(websocket, refusal("room_not_found", f"Room {code!r} not found."))
            await websocket.close()
            return
        code = room.code
        try:
            first = await asyncio.wait_for(websocket.receive_text(), timeout = CLIENT_WAIT_SECONDS)
        except (asyncio.TimeoutError, WebSocketDisconnect):
            await websocket.close()
            return

        if not _names_protocol(first, protocol):
            facts(websocket)["error_code"] = "page_outdated"
            outdated: OutdatedRefusal = {
                "type": "error",
                "code": "page_outdated",
                "message": "This page is older than the server.",
                "params": {},
                "protocol": protocol,
            }
            await _send(websocket, dict(outdated))
            await websocket.close()
            return
        try:
            hello = HELLO.validate_json(first)
        except ValidationError as error:
            await _send(websocket, refusal("invalid_request", f"The first message is not a hello: {error}"))
            await websocket.close()
            return

        token = hello["player_token"].strip()
        seat = await asyncio.to_thread(store.touch, code, token, client = client_label(websocket.headers))
        if seat is None:
            facts(websocket)["error_code"] = "invalid_token"
            await _send(websocket, refusal("invalid_token", "Invalid player token."))
            await websocket.close()
            return

        facts(websocket).update(accepted = True, seat = seat, protocol = hello["protocol"])
        connection = GatewayConnection(websocket = websocket, code = code, seat = seat, token = token)
        connections_by_code[code].append(connection)
        try:
            await _push_connection(connection, force = True)
            while not connection.dropped:
                text = await websocket.receive_text()
                if connection.dropped:
                    return
                current = await asyncio.to_thread(store.touch, code, token)
                if current is None:
                    async with connection.lock:
                        if not connection.dropped:
                            await _gone_locked(connection)
                    return
                try:
                    message = inbound.validate_json(text)
                except ValidationError as error:
                    await _reply(connection, refusal("invalid_request", f"Not a message this table reads: {error}"))
                    continue
                if message["type"] == "ping":
                    await _reply(connection, dict(PONG))
                    await _push_connection(connection)
                elif message["type"] == "hello":
                    await _reply(connection, refusal("invalid_request", "This socket has already said hello."))
                elif current != connection.seat:
                    await _push_connection(connection, force = True)
                    async with connection.lock:
                        if not connection.dropped:
                            await _safe_send(connection, move_refusal(
                                "move_stale", "That move belongs to an earlier seat.", message["decision_key"],
                                message["submission"] if message["type"] == "action" else ""))
                elif message["type"] == "action" and not message["submission"]:
                    async with connection.lock:
                        if connection.dropped:
                            return
                        error = (("move_stale", "That move answers an earlier decision.") if connection.ready
                                 else ("game_not_started", "The game has not started."))
                        await _safe_send(connection, move_refusal(*error, message["decision_key"], ""))
                else:
                    await _act(connection, message, request_id = request_log.request_id())
        except WebSocketDisconnect:
            pass
        finally:
            _drop_connection(connection)

    def _connected_counts() -> tuple[int, int]:
        live_sessions = 0
        sockets = 0
        for group in list(connections_by_code.values()):
            active = [conn for conn in group if not conn.dropped]
            if active:
                live_sessions += 1
                sockets += len(active)
        return live_sessions, sockets

    @dataclass
    class RoomGateway:
        app: FastAPI
        adapter: GatewayAdapter
        send: Callable[[WebSocket, dict], Awaitable[None]]
        notify: Callable[[RoomEvent], Awaitable[None]]
        resync: Callable[[], Awaitable[None]]
        connected_counts: Callable[[], tuple[int, int]]

        @asynccontextmanager
        async def started(
            self,
            *,
            bus_factory: Callable[[], RoomBus | None] | None = None,
        ) -> AsyncIterator[None]:
            """Subscribe before readiness. Uvicorn drains accepted socket handlers before teardown."""
            active = bus if bus_factory is None else bus_factory()
            subscription = None if active is None else await active.subscribe(store.game, _notify, on_reconnect = _resync)
            try:
                yield
            finally:
                if subscription is not None:
                    await subscription.close()

    return RoomGateway(
        app = app,
        adapter = adapter,
        send = _send,
        notify = _notify,
        resync = _resync,
        connected_counts = _connected_counts,
    )


__all__ = [
    "GatewayAdapter",
    "GatewayConnection",
    "GatewayKit",
    "build_room_gateway",
]
