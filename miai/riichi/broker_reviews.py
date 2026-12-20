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
"""One durable review publisher and status reader for the gateway and table backend."""

from typing import Callable

from miai.riichi.admission import Admission, Asker, Entry
from miai.riichi.edit_requests import edit_id
from miai.riichi.modes import bot_for
from miai.riichi.prepare_inputs import PREPARE_QUEUES, PrepareInputs
from miai.riichi.review_requests import EDITED, PACE, SIMULATION, SIMULATION_PACE, UNREAD_EVENTS, check_analysis_size, recorded_model, review_id, simulation_id
from miai.riichi.review_store import REVIEW_ID, ReviewStore, shown
from miai.server.broker.jobs import JobTable
from miai.server.broker.client import Publisher
from miai.server.broker.liveness import pool_descriptor
from miai.server.broker.messages import Body, Message, Schemas
from miai.riichi.messages import REVIEW_QUEUE, SIMULATION_QUEUE, EditReview, Kind, PrepareRun, ReviewRun, SimulationRun
from miai.server.broker.limits import QueueFull
import asyncio
import time
from miai.server.errors import PlayerError


class BrokerReviews:
    def __init__(self, jobs: JobTable, publisher: Publisher, stores: dict[str, ReviewStore], *, schemas: Schemas,
                 admission: Admission, clock: Callable[[], float] = time.time) -> None:
        self.jobs, self.publisher, self.stores = jobs, publisher, stores
        self.schemas = schemas
        self.admission = admission
        self.clock = clock
        self.archives = tuple(dict.fromkeys(stores.values()))
        self.inputs = PrepareInputs(stores['riichi.prepared.v4'], jobs, schemas = schemas)

    def descriptor(self, pool: str, queue: str) -> dict:
        """Consumer readiness and pace can change before the new weights take admissions."""
        state = pool_descriptor(self.jobs, pool, queue)["state"]
        catalog = pool_descriptor(self.jobs, "analysis", queue)
        return dict(state, models = catalog["state"]["models"])

    def simulation_model(self, review: str, mode: str, players: int, models: dict) -> str:
        return models[str(players)][bot_for(players, mode)]

    def table_model(self, request: ReviewRun, pool: dict, header: dict) -> str | None:
        return self.analysis_model(request, pool)

    def analysis_model(self, request: ReviewRun | EditReview, pool: dict) -> str | None:
        models = pool["models"]
        if isinstance(request, EditReview):
            players = len(request.events[1]["scores"])
            return models[str(players)][bot_for(players, request.mode)]
        return recorded_model(request.log, request.mode, models)

    def _payload_store(self, id: str) -> ReviewStore | None:
        for store in self.archives:
            if store.path(id).is_file():
                return store
        return None

    def progress(self, id: str, *, now: float) -> dict:
        if REVIEW_ID.fullmatch(id) is None:
            raise PlayerError('review_not_found', f'No review {id}.')
        row = self.jobs.get(id)
        result = id if row is None or row['result'] is None else row['result']
        if self._payload_store(result) is not None:
            return {'id': id, 'status': 'done'}
        if row is None:
            raise PlayerError('review_not_found', f'No review {id}.')
        if row['state'] == 'done':
            raise FileNotFoundError(f'Completed job {id} has no result {result}.')
        if row['state'] == 'failed':
            failed = dict(id = id, status = 'failed', error = row['error'])
            if row['conflict'] is not None:
                failed['conflict'] = row['conflict']
            return failed
        ahead, remaining = self.jobs.ahead(row, PREPARE_QUEUES, now = now)
        final_start = row['started_at'] if row['queue'] not in PREPARE_QUEUES else None
        if final_start is None:
            elapsed = max(0., now - row['accepted_at'])
            return {'id': id, 'status': 'queued', 'ahead': ahead,
                    'elapsed': round(elapsed, 2), 'estimate': round(elapsed + remaining, 2)}
        estimate = round(row['expected_seconds'], 2)
        return {'id': id, 'status': 'running', 'ahead': ahead,
                'elapsed': round(max(0., now - final_start), 2), 'estimate': estimate}

    def payload(self, id: str, *, now: float) -> dict:
        return self.completed(id, now = now)[1]

    def branch_source(self, id: str, *, now: float) -> dict:
        return self.payload(id, now = now)

    def completed(self, id: str, *, now: float) -> tuple[str, dict]:
        progress = self.progress(id, now = now)
        if progress['status'] != 'done':
            raise PlayerError('review_not_found', f'No finished review {id}.')
        return self._result(id)

    def _result(self, id: str) -> tuple[str, dict]:
        row = self.jobs.get(id)
        result = id if row is None or row['result'] is None else row['result']
        return result, self._payload_store(result).stored(result)

    def reviewer(self, result: str) -> str:
        """Hosted reviews always run on the integrated engine."""
        return 'miai'

    def status(self, id: str, *, now: float) -> dict:
        progress = self.progress(id, now = now)
        if progress["status"] == "done":
            result, payload = self._result(progress["id"])
            progress["reviewer"] = self.reviewer(result)
            progress["review"] = shown(payload)
        return progress

    def _admit_sync(self, id: str, queue: str, kind: Kind, body: Body, *, asker: Asker, request_id: str, now: float,
                    mode: str, source: str, client: str | None, seat: int, events: int | None,
                    expected_seconds: float) -> int | None:
        if kind == Kind.PREPARE:
            pool_descriptor(self.jobs, 'prepare', queue)
        # Simulation runs directly on its own queue but reserves a slot in the main review class.
        destination = body.target if isinstance(body, PrepareRun) else REVIEW_QUEUE
        store = self.stores[destination]
        with store.locked(), self.inputs.locked():
            current = self.jobs.get(id)
            cached = store.path(id).is_file() or current is not None and current['result'] is not None
            existing = cached or current is not None and current['state'] == 'queued'
            message = Message(id, request_id, now, kind, body, schemas = self.schemas)
            retain = kind == Kind.PREPARE and not existing
            if retain:
                self.inputs.write(id, queue, message)
            entry = Entry(id = id, queue = queue, kind = kind.value, message = message, destination = destination,
                          capacity = self.publisher.topology.queues[destination].admission_limit, existing = existing,
                          mode = mode, source = source, client = client, seat = seat, events = events,
                          expected_seconds = expected_seconds, now = now)
            try:
                with self.jobs.database.write_transaction() as conn:
                    return self.admission.enter_in(conn, self.jobs, entry, asker)
            except (QueueFull, PlayerError):
                if retain:
                    self.inputs.path(id).unlink(missing_ok = True)
                raise

    async def publish(self, id: str, queue: str, kind: Kind, body: Body, *, asker: Asker, request_id: str, now: float,
                      mode: str, source: str, client: str | None, seat: int, events: int | None,
                      expected_seconds: float) -> dict:
        row = await asyncio.to_thread(
            self._admit_sync, id, queue, kind, body, asker = asker, request_id = request_id, now = now,
            mode = mode, source = source, client = client, seat = seat, events = events,
            expected_seconds = expected_seconds)
        if row is not None:
            await self.jobs.outbox.dispatch(self.publisher, row)
        return await asyncio.to_thread(self.progress, id, now = now)

    async def review(self, body: ReviewRun, queue: str, model: str | None, *, asker: Asker, request_id: str, now: float,
                     pace: float) -> dict:
        if type(body.log.get('events')) is list:
            check_analysis_size(len(body.log['events']))
        id = review_id(body.log, body.seat, body.mode, model)
        return await self.publish(id, 'riichi.prepare.v4', Kind.PREPARE, PrepareRun(target = queue, request = body), asker = asker,
            request_id = request_id, now = now,
            mode = body.mode, source = body.source, client = body.client, seat = body.seat,
            events = None, expected_seconds = UNREAD_EVENTS * pace)

    async def simulate(self, body: SimulationRun, model: str, *, asker: Asker, request_id: str, now: float, pace: float) -> dict:
        asked = body.simulate
        check_analysis_size(len(asked.events), multiplier = SIMULATION_PACE)
        id = simulation_id(asked.review, asked.at, asked.deal, asked.belief, model)
        return await self.publish(id, SIMULATION_QUEUE, Kind.SIMULATION, body, asker = asker, request_id = request_id, now = now,
            mode = asked.mode, source = SIMULATION, client = body.client, seat = asked.seat,
            events = len(asked.events), expected_seconds = len(asked.events) * SIMULATION_PACE * pace)

    async def edit(self, body: EditReview, model: str, *, asker: Asker, history_belief: str, request_id: str, now: float) -> dict:
        check_analysis_size(len(body.events))
        id = edit_id(body.events, body.names, body.seat, body.east, body.mode, model, history_belief = history_belief)
        return await self.publish(id, 'riichi.prepare.interactive.v5', Kind.PREPARE, PrepareRun(target = 'riichi.prepared.edit.v4', request = body),
            asker = asker, request_id = request_id, now = now,
            mode = body.mode, source = EDITED, client = body.client, seat = body.seat,
            events = len(body.events), expected_seconds = len(body.events) * PACE)
