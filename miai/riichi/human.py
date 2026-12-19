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
"""Hosted admission and the two mutually exclusive credentials on checked requests."""

from typing import Literal, Protocol

type Kind = Literal["turnstile", "pow"]
HEADERS: dict[Kind, str] = {"turnstile": "X-Human-Check", "pow": "X-Proof-Of-Work"}
CHECKED = {"parameters": [
    {"in": "header", "name": header, "required": False, "schema": {"type": "string"}}
    for header in HEADERS.values()
]}


class HumanCheck(Protocol):
    site_key: str
    modulus: str
    steps: int

    def verify(self, kind: Kind, token: str, *, remoteip: str | None) -> str | None:
        """Return the page note on success, raise PlayerError on refusal."""
        ...
