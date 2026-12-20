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
"""Backend dependencies: shared archives/jobs, table publication and operator reads."""

from __future__ import annotations

from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncContextManager, Callable

from fastapi import Request

from miai.server.broker.outbox import Outbox
from miai.riichi.admission import Admission
from miai.riichi.broker_reviews import BrokerReviews
from miai.riichi.review_store import ReviewStore
from miai.riichi.seat_queries import SeatQueries
from miai.server.broker.client import Publisher
from miai.server.broker.events import JobEvents
from miai.riichi.game_logs import GameLogs
from miai.server.broker.jobs import JobTable
from miai.server.broker.liveness import LivePools
from miai.server.broker.topology import Topology
from miai.server.faults import Faults


@dataclass(frozen = True)
class Backend:
    jobs: JobTable
    stores: dict[str, ReviewStore]
    pools: LivePools
    topology: Topology
    faults: Faults
    connect: Callable[[], AsyncContextManager[Publisher]]
    request_facts: Callable[[Request], dict]
    worker: str
    events: JobEvents
    seats: SeatQueries
    logs: GameLogs
    majsoul_links: bool
    admission: Admission

    def make_reviews(self, publisher: Publisher) -> BrokerReviews:
        return BrokerReviews(self.jobs, publisher, self.stores, schemas = self.events.schemas, admission = self.admission)

    @asynccontextmanager
    async def connected(self):
        async with self.connect() as publisher, self.seats.opened():
            async with (self.jobs.outbox.serving(publisher, "analysis"),
                        Outbox(self.jobs.database).serving(publisher, "edge")):
                yield self.make_reviews(publisher)
