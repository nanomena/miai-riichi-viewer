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
"""Open a game log directly or through the configured HTTP proxy."""

from __future__ import annotations

import urllib.parse
import urllib.request


MAJSOUL_HOSTS = ("game.maj-soul.com", "game.maj-soul.net", "game.mahjongsoul.com", "mahjongsoul.game.yo-star.com")


def majsoul_url(text: str) -> urllib.parse.SplitResult | None:
    url = urllib.parse.urlsplit(text.strip())
    return url if url.scheme in ("http", "https") and url.hostname in MAJSOUL_HOSTS else None


class _RelayHandler(urllib.request.ProxyHandler):
    def proxy_open(self, request: urllib.request.Request, proxy: str, scheme: str) -> None:
        # ProxyHandler's default calls proxy_bypass even for an explicit mapping.
        # This HTTP relay is the route, independently of no_proxy and the OS.
        request.set_proxy(urllib.parse.urlsplit(proxy).netloc, "http")


def relay_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    """Use only the configured HTTP relay, or a direct route when none is configured."""

    handler = _RelayHandler(dict(http = proxy, https = proxy)) if proxy is not None else urllib.request.ProxyHandler({})
    return urllib.request.build_opener(handler)
