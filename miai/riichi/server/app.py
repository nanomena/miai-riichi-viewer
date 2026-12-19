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
"""Riichi stateless table gateway, editor and action backend; reviews and links use the gateway."""

from __future__ import annotations

from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from functools import partial
import logging
import time
from typing import AsyncIterator, Awaitable, Callable, Optional

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from miai.requests.sender import RequestLogSender
from miai.requests.store import RequestStore
from miai.riichi.action_inputs import MJAI_HISTORY
from miai.riichi.backend import Backend
from miai.riichi.branch_deals import draw_deal, system_shuffle
from miai.riichi.human import HumanCheck

from miai.riichi.analysis_routes import GatewayState, install_analysis, install_capabilities
from miai.riichi.review_requests import LogOrigins
from miai.riichi.review_requests import LinkCounters, RequestAdmission
from miai.riichi.server.review_logs import install_review_logs
from miai.riichi.server.room_routes import PLAYER_PATHS, TableGatewayAdapter, install_room_routes
from miai.riichi.server.action_docs import ACTION_API_DESCRIPTION, EXAMPLE_INPUTS
from miai.riichi.server.action_options import OPTIONS_SECONDS, AddressPace, add_options_route
from miai.riichi.table_commands import TableGateway
from miai.server.action_follow import FollowStats
from miai.server.broker.commands import Commands, install_commands
from miai.server.errors import (
    install_error_handlers,
    page_fault_recorder,
)
from miai.server.inference import ActionQueryService, BATCH_SECONDS, build_action_router
from miai.server.lifecycle import GameServer
from miai.server.page_problems import SOURCE_MAPS, SourceMaps, build_page_problem_router
from miai.server.protocol import PageProtocol, PageRouter, identity_for
from miai.server.room_bus import BrokerRoomBus, RoomBus
from miai.server.room_gateway import build_room_gateway
from miai.server.spa import mount_spa

log = logging.getLogger("miai.riichi.server")

PAGE_PATHS = [
    *PLAYER_PATHS,
    "/vs/{name}",
    "/debug",
    "/changelog",
    "/understand",
    "/stats",
    "/health",
]


def create_app(
    *,
    request_log: RequestLogSender,
    request_store: RequestStore,
    backend: Backend,
    frontend_dist: Optional[str],
    read_link: Callable[[Request, str], Awaitable[Response]],
    human: Optional[HumanCheck] = None,
    tables: Optional[TableGateway] = None,
    room_bus: Optional[RoomBus] = None,
    action_batch_seconds: float = BATCH_SECONDS,
) -> GameServer:
    """Riichi room gateway with local Action inference and broker-backed table play."""

    faults = backend.faults
    if tables is not None:
        adapter = TableGatewayAdapter(tables)
        kit = build_room_gateway(
            service = "riichi",
            request_log = request_log,
            title = "Miai Riichi Viewer",
            store = tables.store,
            adapter = adapter,
            faults = faults,
            bus = room_bus,
            state = tables,
            state_attr = "tables",
        )
        app = kit.app
    else:
        kit = None
        app = FastAPI(title = "Miai Riichi Viewer")
        install_commands(app, Commands(backend.jobs.database))
        install_error_handlers(app, record_fault = page_fault_recorder(faults))
        app.add_middleware(PageProtocol, protocol = identity_for("riichi"))
        app.state.request_service = "riichi"
        app.state.request_log = request_log
        app.add_middleware(CORSMiddleware, allow_origins = ["*"], allow_methods = ["*"], allow_headers = ["*"])

    app.state.faults = faults
    app.state.backend = backend
    action_follow = FollowStats(request_store, "riichi", MJAI_HISTORY)
    action_queries = ActionQueryService(
        backend.seats,
        follow_stats = action_follow,
        max_pending = backend.seats.batch_limit,
        batch_seconds = action_batch_seconds,
    )
    app.state.action_queries = action_queries
    action_router = build_action_router(
        action_queries,
        request_log = request_log,
        follow_stats = action_follow,
        description = ACTION_API_DESCRIPTION,
        example_inputs = EXAMPLE_INPUTS,
    )
    allowances = backend.allowances
    pace = (AddressPace(OPTIONS_SECONDS, database = backend.jobs.database, clock = time.time)
            if allowances is not None else None)
    add_options_route(
        action_router,
        action_queries,
        backend.seats,
        pace = pace,
        example_inputs = EXAMPLE_INPUTS,
    )
    app.include_router(action_router)
    links = LinkCounters()
    app.state.allowances = allowances
    admission = RequestAdmission(human, links)
    install_analysis(app, read_link = read_link)

    page = PageRouter()

    install_review_logs(app)

    install_capabilities(page, human, majsoul_links = backend.majsoul_links,
                         tenhou_dispatch = False, health = False)

    if tables is not None:
        install_room_routes(page, app, tables = tables, backend = backend,
                            request_log = request_log, admission = admission)

    app.include_router(page)
    app.include_router(build_page_problem_router(faults, SourceMaps(SOURCE_MAPS / "riichi/frontend/dist/maps")))

    if frontend_dist:
        mount_spa(
            app,
            frontend_dist = str(frontend_dist),
            routes = PAGE_PATHS,
        )

    @dataclass
    class RiichiServer:
        app: FastAPI

        @asynccontextmanager
        async def started(self) -> AsyncIterator[None]:
            async with AsyncExitStack() as connections:
                app.state.reviews = await connections.enter_async_context(backend.connected())
                app.state.gateway = GatewayState(app.state.reviews, Commands(backend.jobs.database),
                    app.state.reviews.publisher, admission, allowances, LogOrigins(backend.jobs.database),
                    backend.logs, faults, backend.request_facts, partial(draw_deal, shuffle = system_shuffle))
                if tables is not None and tables.commands.client is None:
                    tables.commands.connect(app.state.reviews.publisher)
                    connections.callback(tables.commands.disconnect, app.state.reviews.publisher)
                if kit is not None:
                    def bus() -> RoomBus:
                        return room_bus if room_bus is not None else BrokerRoomBus(app.state.reviews.publisher)

                    await connections.enter_async_context(kit.started(bus_factory = bus))
                yield

    return RiichiServer(app)
