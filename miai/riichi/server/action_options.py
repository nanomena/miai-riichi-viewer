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
"""The Riichi evaluation API's second entry: one query whose answer says what it chose among."""

from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from miai.requests.middleware import facts
from miai.riichi.seat_queries import SeatQueries
from miai.server.inference import ActionAnswer, ActionBatchResponse, ActionQuery, ActionQueryService


class ActionOptionsRequest(BaseModel):
    model_config = ConfigDict(extra = "forbid", strict = True)

    queries: list[ActionQuery] = Field(min_length = 1, max_length = 1, description = "One query.")


def add_options_route(router: APIRouter, service: ActionQueryService, seats: SeatQueries, *,
                      check: Callable[[Request], None], example_inputs: dict[str, Any]) -> None:
    """``check`` passes a query to this entry or raises its refusal (the host's ``Admission.check_options``)."""

    async def options(payload: ActionOptionsRequest, request: Request) -> ActionBatchResponse:
        check(request)
        answers = await service.answer(payload.queries, seats.step_with_options, 0., request_facts = facts(request))
        return ActionBatchResponse(answers = [ActionAnswer(**answer) for answer in answers])

    router.add_api_route(
        "/api/act/options",
        options,
        methods = ["POST"],
        response_model = ActionBatchResponse,
        summary = "Ask one player for its next action and what it chose among",
        openapi_extra = {
            "requestBody": {"content": {"application/json": {"examples": {
                name: {"value": {"queries": [{"player": "PLAYER", "input": value}]}}
                for name, value in example_inputs.items()
            }}}},
        },
        responses = {422: {"description": "Invalid request"}, 429: {"description": "Too many requests, or queue full"}},
    )
