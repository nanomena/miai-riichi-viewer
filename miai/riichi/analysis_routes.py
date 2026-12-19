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
"""The review/log HTTP gateway: no model, tracker or game-rule imports; the games it serves at ``/log/<id>`` are files
other processes wrote."""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass
import json
import time
from typing import Awaitable, Callable
import urllib.parse

from fastapi import FastAPI, Request, Response
from pydantic_core import to_json
from starlette.responses import JSONResponse

from miai.riichi.broker_reviews import AddressAdmission, BrokerReviews, NormalQueueBusy
from miai.riichi.edit_requests import checked_stream, edit_id
from miai.riichi.frames import ReviewFrame
from miai.riichi.human import CHECKED, HumanCheck as Verifier
from miai.riichi.game_logs import GameLogs, round_links
from miai.server.broker.commands import Commands, Receipt
from miai.riichi.limits import Allowances, Service
from miai.riichi.review_requests import LogOrigins, RequestAdmission, TENHOU, game_id, link_in, refused, review_id, simulation_id
from miai.riichi.wire import (BranchRequest, CheckedEdit, EditCheck, EditRequest, HumanCheck, LinkRequest, ReadLink, ReviewProgress,
                              ReviewRequest, ReviewStatus)
from miai.riichi.tenhou import parse_link
from miai.requests.record import read_zone
from miai.server.broker.client import BrokerClient, BrokerUnavailable
from miai.server.broker.limits import QueueFull
from miai.server.broker.liveness import pool_descriptor
from miai.riichi.messages import (SIMULATION_QUEUE, EditOrigin, EditReview, Kind, LogsFetch,
                                  PrepareCheck, ReviewRun, SimulationParameters, SimulationRun)
from miai.server.broker.messages import Message, MessagePriority
from miai.server.errors import PlayerError, service_unavailable_response
from miai.server.protocol import PageRouter
from miai.server.faults import Faults
from miai.requests.visitors import BROWSER, SCRIPT, client_of, visitor_address

MAIN, FETCH = "riichi.prepared.v4", "riichi.fetch.v2"
EDIT = "riichi.prepared.edit.v4"
INTERACTIVE = 'riichi.prepare.interactive.v5'


def review_client(user_agent: str | None, *, human_checked: bool, cdata: str | None) -> str:
    """``browser`` only for a browser User-Agent that carried the page's time-zone note when checked."""

    if client_of(user_agent) == SCRIPT:
        return SCRIPT
    if human_checked:
        zone, offset = read_zone(cdata)
        if zone is None or zone == "?" or offset is None:
            return SCRIPT
    return BROWSER


@dataclass
class GatewayState:
    reviews: BrokerReviews
    commands: Commands
    client: BrokerClient
    admission: RequestAdmission
    allowances: Allowances | None
    origins: LogOrigins
    logs: GameLogs
    faults: Faults
    request_facts: Callable[[Request], dict]
    branch_deal: Callable[[list[dict], int, str], dict[str, list[int]]]
    clock: Callable[[], float] = time.time

    def priority(self, address: str, game: str, service: Service, noted: dict) -> MessagePriority | AddressAdmission:
        if self.allowances is None:
            return MessagePriority.HIGH if service is Service.REVIEW else MessagePriority.NORMAL
        return AddressAdmission(self.allowances, address, game, service, noted)


AnalysisModel = Callable[[ReviewRun | EditReview, dict], str | None]


async def checked(request: Request, body: ReviewRequest | EditRequest) -> str:
    """Record the input and identify the client at the HTTP admission boundary."""
    request.state.broker_input = body.model_dump()
    access = request.app.state.gateway.admission
    cdata = await access.checked(request)
    return review_client(request.headers.get("user-agent"), human_checked = access.human is not None, cdata = cdata)


async def submit_review(body: ReviewRequest, request: Request, model_for: AnalysisModel, *, client: str) -> ReviewProgress:
    state = request.app.state.gateway
    try:
        descriptor = await asyncio.to_thread(state.reviews.descriptor, "review", MAIN)
        noted = state.request_facts(request)
        address = visitor_address(request.headers.get("x-visitor"))
        asked = ReviewRun(log = body.log, seat = body.seat, mode = body.mode, client = client,
                          source = await asyncio.to_thread(state.origins.of, body.log), miai_seats = [])
        model = await asyncio.to_thread(model_for, asked, descriptor)
        id = review_id(body.log, body.seat, body.mode, model)
        noted.setdefault("refs", {}).update(review = id, job = id)
        return await state.reviews.review(asked, MAIN, model, priority = state.priority(address, game_id(body.log), Service.REVIEW, noted),
            request_id = noted["request_id"], now = state.clock(), pace = descriptor["queues"][MAIN]["pace"])
    except NormalQueueBusy:
        state.request_facts(request)["refused"] = "normal_throttle"
        raise PlayerError("review_queue_full", "Reviews are busy. Try again later.") from None
    except QueueFull as error:
        state.admission.links.queue_full += 1
        raise PlayerError("review_queue_full", f"{error.limit} reviews are waiting.") from None


async def submit_edit_review(body: EditRequest, request: Request, model_for: AnalysisModel, *,
                             client: str) -> ReviewProgress:
    state = request.app.state.gateway
    noted = state.request_facts(request)
    events = checked_stream(body.events, body.seat)
    if not 0 <= body.focus < len(events):
        raise PlayerError('log_unreadable', 'The frame lies inside the stream.')
    if body.results:
        raise PlayerError('log_unreadable', 'An unfinished position has no settled results.')
    seats = [] if body.source is None else (await asyncio.to_thread(state.reviews.payload, body.source,
                                                                  now = state.clock()))["miai_seats"]
    descriptor = await asyncio.to_thread(state.reviews.descriptor, "edit", EDIT)
    belief = descriptor["queues"][EDIT]["history_belief"]
    address = visitor_address(request.headers.get("x-visitor"))
    asked = EditReview(events = events, seat = body.seat, east = body.east, names = body.names, mode = body.mode,
        results = body.results, edited = EditOrigin(review = body.source, focus = body.focus, edited = []),
        client = client, miai_seats = seats)
    model = await asyncio.to_thread(model_for, asked, descriptor)
    id = edit_id(events, body.names, body.seat, body.east, body.mode, model, history_belief = belief)
    noted.setdefault("refs", {}).update(review = id, job = id)
    try:
        return await state.reviews.edit(asked, model, history_belief = belief,
                                       priority = state.priority(address, id, Service.EDIT, noted),
                                       request_id = noted["request_id"], now = state.clock())
    except QueueFull as error:
        links = state.admission.links
        links.queue_full += 1
        raise PlayerError("review_queue_full", f"{error.limit} editor analyses are waiting.") from None


def fetch_message(request: Request, source: str, link: dict) -> tuple[Message, dict]:
    state = request.app.state.gateway
    asked = LogsFetch(source = source, link = link)
    request.state.broker_input = asked.model_dump()
    noted = state.request_facts(request)
    message = Message("fetch:" + noted["request_id"], noted["request_id"], state.clock(), Kind.FETCH,
                      asked, schemas = state.client.schemas)
    noted.setdefault("refs", {}).update(site = source, job = message.message_id)
    return message, noted


async def read_tenhou(request: Request, text: str) -> Response:
    state = request.app.state.gateway
    message, _ = fetch_message(request, TENHOU, asdict(parse_link(text)))
    return await state.commands.accept(state.client, FETCH, message)


def install_capabilities(page: PageRouter, human: Verifier | None, *, majsoul_links: bool,
                         tenhou_dispatch: bool, health: bool) -> None:
    @page.get("/api/human-check")
    async def human_check() -> HumanCheck:
        """Tell the page which services it can use before it sends requests."""
        proof = None if human is None else dict(modulus = human.modulus, steps = human.steps, now = time.time_ns() // 1_000_000)
        return dict(site_key = human.site_key if human is not None else None, proof_of_work = proof,
                    majsoul_links = majsoul_links, tenhou_dispatch = tenhou_dispatch, health = health)


def install_analysis(app: FastAPI, *, read_link: Callable[[Request, str], Awaitable[Response]]) -> None:
    @app.exception_handler(BrokerUnavailable)
    async def unavailable(request: Request, error: BrokerUnavailable):
        return service_unavailable_response("Analysis is unavailable. Try again.")

    @app.exception_handler(PlayerError)
    async def player_error(request: Request, error: PlayerError):
        answer = refused(error)
        return JSONResponse(dict(detail = answer.detail), status_code = answer.status_code, headers = answer.headers)

    page = PageRouter()

    @page.get("/api/reviews/{id}", response_model = ReviewStatus)
    async def status(id: str, request: Request) -> Response:
        state = request.app.state.gateway
        request.state.broker_input = dict(id = id)
        # A stored review was checked against its declaration when it was written (review_store.write_review): it is
        # served as it is, never checked again on a read.
        answer = await asyncio.to_thread(lambda: to_json(state.reviews.status(id, now = state.clock())))
        return Response(answer, media_type = "application/json")

    @page.post("/api/reviews", openapi_extra = CHECKED)
    async def review(body: ReviewRequest, request: Request) -> ReviewProgress:
        return await submit_review(body, request, request.app.state.gateway.reviews.analysis_model,
                                   client = await checked(request, body))

    @page.post("/api/reviews/{id}/simulate", openapi_extra = CHECKED)
    async def simulate(id: str, body: BranchRequest, request: Request) -> ReviewProgress:
        state = request.app.state.gateway
        request.state.broker_input = dict(id = id, **body.model_dump())
        access, links = state.admission, state.admission.links
        cdata = await access.checked(request)
        client = review_client(request.headers.get("user-agent"), human_checked = access.human is not None, cdata = cdata)
        try:
            payload = await asyncio.to_thread(state.reviews.branch_source, id, now = state.clock())
            frame = ReviewFrame.read(payload["events"], body.at)
            record = frame.record
            descriptor = await asyncio.to_thread(state.reviews.descriptor, "review", SIMULATION_QUEUE)
            model = await asyncio.to_thread(state.reviews.simulation_model, id, payload["mode"],
                                            len(payload["events"][1]["scores"]), descriptor["models"])
            deal = await asyncio.to_thread(state.branch_deal, record, frame.point, body.belief)
            job = simulation_id(id, body.at, deal, body.belief, model)
            address = visitor_address(request.headers.get("x-visitor"))
            events = payload["events"][:frame.first] + record[1:]
            asked = SimulationRun(simulate = SimulationParameters(review = id, events = events,
                east = payload["east"], seat = payload["seat"], mode = payload["mode"], at = body.at, deal = deal,
                belief = body.belief), client = client)
            noted = state.request_facts(request)
            noted.setdefault("refs", {}).update(review = job, job = job)
            return await state.reviews.simulate(asked, model, priority = state.priority(address, job, Service.REVIEW, noted),
                request_id = noted["request_id"], now = state.clock(), pace = descriptor["queues"][SIMULATION_QUEUE]["pace"])
        except NormalQueueBusy:
            state.request_facts(request)["refused"] = "normal_throttle"
            raise PlayerError("review_queue_full", "Reviews are busy. Try again later.") from None
        except QueueFull as error:
            links.queue_full += 1
            raise PlayerError("review_queue_full", f"{error.limit} reviews are waiting.") from None

    @page.post("/api/edits/review", openapi_extra = CHECKED)
    async def edit_review(body: EditRequest, request: Request) -> ReviewProgress:
        return await submit_edit_review(body, request, request.app.state.gateway.reviews.analysis_model,
                                        client = await checked(request, body))

    @page.post('/api/edits/check', response_model = CheckedEdit, responses = {202: {"model": Receipt}})
    async def edit_check(body: EditCheck, request: Request) -> Response:
        state = request.app.state.gateway
        request.state.broker_input = body.model_dump()
        noted = state.request_facts(request)
        await asyncio.to_thread(pool_descriptor, state.reviews.jobs, 'prepare', INTERACTIVE)
        message = Message('check:' + noted['request_id'], noted['request_id'], state.clock(), Kind.EDIT_CHECK,
            PrepareCheck(**body.model_dump()), schemas = state.client.schemas)
        noted.setdefault("refs", {}).update(job = message.message_id)
        return await state.commands.accept(state.client, INTERACTIVE, message)

    @page.post("/api/logs", openapi_extra = CHECKED, response_model = ReadLink, responses = {202: {"model": Receipt}})
    async def logs(body: LinkRequest, request: Request) -> Response:
        state = request.app.state.gateway
        access, counters = state.admission, state.admission.links
        await access.checked(request)
        text = link_in(body.link)
        try:
            return await read_link(request, text)
        except PlayerError as error:
            site = urllib.parse.urlsplit(text).hostname or "no site"
            counters.refused[(error.code, site)] += 1
            raise

    app.include_router(page)

    # Not a route a page calls but where its links lead: the kept game, as the file it was written to.
    @app.get("/log/{id}")
    async def kept_log(id: str, request: Request) -> Response:
        log = await asyncio.to_thread(request.app.state.gateway.logs.read, id)
        if log is None:
            raise PlayerError("log_not_found", "No game is kept under that id.")
        return Response(round_links(json.loads(log)), media_type = "text/plain",
                        headers = {"Cache-Control": "public, max-age=31536000, immutable"})
