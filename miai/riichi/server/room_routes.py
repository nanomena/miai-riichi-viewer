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
"""Shared room requests, seat actions and review takeovers."""

from __future__ import annotations

import asyncio
import time
from fastapi import FastAPI, Request

from miai.requests.middleware import facts
from miai.requests.sender import RequestLogSender
from miai.requests.visitors import client_of, visitor_address
from miai.riichi.human import CHECKED
from miai.riichi.backend import Backend
from miai.riichi.game_book import ROOM_PLAYERS
from miai.riichi.messages import ReviewRun
from miai.riichi.review_requests import RequestAdmission, TABLE, check_point, refused
from miai.riichi.table_commands import TableGateway
from miai.riichi.wire import (
    BranchRequest, KeptLog, LeftTable, OpenedTable, PageMessage, ReviewProgress, RoomInfo, SeatRequest,
    ServerMessage, TableRequest,
)
from miai.server.broker.commands import Receipt
from miai.server.broker.limits import QueueFull
from miai.server.broker.messages import MessagePriority
from miai.server.errors import PlayerError, refusal_http_error, service_unavailable_response
from miai.server.protocol import PageRouter


class TableGatewayAdapter:
    """The shared stateless room gateway's hooks for Riichi live tables."""

    inbound = PageMessage
    outbound = ServerMessage
    room_answer = RoomInfo

    def __init__(self, tables: TableGateway) -> None:
        self.tables = tables
        self.bot_identity = tables.bots_by_players[4]

    async def submit_action(
        self,
        code: str,
        seat: str,
        action: dict,
        decision_key: str,
        *,
        token: str,
        submission: str,
        request_id: str,
    ) -> None:
        await self.tables.action(
            code = code,
            seat = seat,
            action = action,
            decision_key = decision_key,
            token = token,
            submission = submission,
            request_id = request_id,
        )

    async def submit_extra(self, code: str, seat: str, message: dict, *, token: str, request_id: str) -> None:
        raise TypeError(f"Riichi pages send no {message['type']!r} message.")


PLAYER_PATHS = [
    "/",
    "/play",
    "/e",
    "/p/{code}",
    "/r/{id}",
    "/r/{id}/simulate/{at}/{belief}",
    "/r/{id}/take-over/{at}/{belief}",
]

def check_table_capacity(body: TableRequest, tables: TableGateway) -> None:
    try:
        tables.check_capacity()
        tables.seats.check("table", ROOM_PLAYERS[body.mode] - 1, tables = tables.promised_seats())
    except PlayerError as error:
        raise refused(error) from None


async def submit_table(body: TableRequest, request: Request, tables: TableGateway, *, request_id: str) -> OpenedTable:
    """Publish through the same command and receipt path for both clients."""
    try:
        if body.single and body.east:
            raise ValueError("A single hand is East 1 of a hanchan, not of an East-only game.")
        length = "single" if body.single else "east" if body.east else "south"
        opened = await tables.open(
            mode = body.mode,
            address = visitor_address(request.headers.get("x-visitor")),
            length = length,
            style = body.style,
            display_name = body.display_name,
            client = client_of(request.headers.get("user-agent")),
            request_id = request_id,
        )
    except QueueFull:
        return service_unavailable_response("Tables are busy. Try again.")
    except PlayerError as error:
        raise refused(error) from None
    except ValueError as error:
        raise refusal_http_error(error) from None
    return opened


def install_room_routes(page: PageRouter, app: FastAPI, *, tables: TableGateway, backend: Backend,
                        request_log: RequestLogSender, admission: RequestAdmission) -> None:
    def stored_review(id: str) -> dict:
        return app.state.reviews.branch_source(id, now = time.time())

    @page.post("/api/rooms", openapi_extra = CHECKED, responses = {202: {"model": Receipt}})
    async def open_table(body: TableRequest, request: Request) -> OpenedTable:
        """A new table against Miai: the player's seat and the token that holds it."""

        check_table_capacity(body, tables)
        await admission.checked(request)
        return await submit_table(body, request, tables,
                                  request_id = facts(request).get("request_id") or request_log.request_id())

    @page.post("/api/rooms/{code}/leave", responses = {202: {"model": Receipt}})
    async def leave_table(code: str, body: SeatRequest, request: Request) -> LeftTable:
        try:
            return await tables.leave(code = code, player_token = body.player_token,
                                      request_id = facts(request).get("request_id") or request_log.request_id())
        except PlayerError as error:
            raise refused(error) from None
        except QueueFull:
            return service_unavailable_response("Tables are busy. Try again.")

    @page.post("/api/rooms/{code}/log")
    async def table_log(code: str, body: SeatRequest) -> KeptLog:
        """Where a finished table's game is kept, for its player only."""

        try:
            return await tables.log(code = code, player_token = body.player_token)
        except PlayerError as error:
            raise refused(error) from None

    @page.post("/api/rooms/{code}/review")
    async def review_table(code: str, body: SeatRequest, request: Request) -> ReviewProgress:
        try:
            room = await asyncio.to_thread(tables.store.get, code)
            if room is None:
                raise PlayerError("room_not_found", f"Table {code!r} not found.")
            if room.tokens.get(body.player_token) is None:
                raise PlayerError("invalid_token", "That token holds no seat at this table.")
            producer = app.state.reviews
            existing_review = room.header.get("review_id")
            if existing_review is not None:
                return producer.progress(existing_review, now = time.time())
            info = await tables.review_input(
                code = code,
                player_token = body.player_token,
            )
            descriptor = await asyncio.to_thread(producer.descriptor, "review", "riichi.prepared.v4")
            asked = ReviewRun(
                log = info["log"],
                seat = info["seat"],
                mode = info["mode"],
                source = TABLE,
                client = client_of(request.headers.get("user-agent")),
                miai_seats = info["miai_seats"],
            )
            noted = backend.request_facts(request)
            answer = await producer.review(
                asked,
                "riichi.prepared.v4",
                await asyncio.to_thread(producer.table_model, asked, descriptor, room.header),
                priority = MessagePriority.HIGH,
                request_id = noted["request_id"],
                now = time.time(),
                pace = descriptor["queues"]["riichi.prepared.v4"]["pace"],
            )
            noted.setdefault("refs", {}).update(review = answer["id"], job = answer["id"])
        except QueueFull as error:
            raise refused(PlayerError("review_queue_full", f"{error.limit} reviews are waiting.")) from None
        except PlayerError as error:
            raise refused(error) from None
        await asyncio.to_thread(tables.store.update_header, code, {"review_id": answer["id"]})
        return answer

    @page.post("/api/reviews/{id}/take-over", openapi_extra = CHECKED, responses = {202: {"model": Receipt}})
    async def take_over_review(id: str, body: BranchRequest, request: Request) -> OpenedTable:
        """A single-hand table from point ``at`` of the review's game."""

        try:
            tables.check_capacity()
        except PlayerError as error:
            raise refused(error) from None
        await admission.checked(request)
        try:
            facts(request).setdefault("refs", {})["review"] = id
            payload = await asyncio.to_thread(stored_review, id)
            tables.seats.check("table", len(payload["names"]) - 1, tables = tables.promised_seats())
            check_point(payload["events"], body.at)
            opened = await tables.from_review(
                address = visitor_address(request.headers.get("x-visitor")),
                events = payload["events"],
                at = body.at,
                belief = body.belief,
                seat = payload["seat"],
                style = payload["mode"],
                names = payload["names"],
                source_length = "east" if payload["east"] else "south",
                review = id,
                client = client_of(request.headers.get("user-agent")),
                request_id = facts(request).get("request_id") or request_log.request_id(),
            )
        except QueueFull:
            return service_unavailable_response("Tables are busy. Try again.")
        except PlayerError as error:
            raise refused(error) from None
        return opened
