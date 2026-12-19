#!/usr/bin/env python3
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
"""A tiny viewer process for the Node and Electron lifecycle tests."""

from contextlib import asynccontextmanager
import json
from pathlib import Path
import select
import sys

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import HTMLResponse
import uvicorn

from miai.riichi.local.desktop import DesktopServer, bound_socket, parent_pipes

assert sys.argv[1:4] == ['-m', 'miai.riichi.local.desktop', '--data']
data = Path(sys.argv[4])
assert sys.argv[5] == '--port'
port = int(sys.argv[6])
executable = Path(sys.argv[0])
if executable.name == 'python3':
    assert port == 0
    models = executable.parents[2] / 'app' / 'models'
else:
    models = data / 'models'
assert sys.argv[7:] == ['--models', str(models)]


@asynccontextmanager
async def lifespan(app):
    while (data / 'hold').exists():
        if select.select([sys.stdin], [], [], 0.05)[0]:
            assert sys.stdin.buffer.read(1) == b''
            (data / 'quit-during-warmup').touch()
            break
    catalog = {str(n): [dict(label = 'Miai A', roles = ['play', 'review'],
                            slot = dict(protocol = 'integrated'), mode = 'first')] for n in (3, 4)}
    (data / 'comparisons.json').write_text(json.dumps(catalog))
    (data / 'library' / 'games').mkdir(parents = True, exist_ok = True)
    (data / 'warmed').touch()
    try:
        yield
    finally:
        (data / 'drained').touch()


app = FastAPI(lifespan = lifespan)


@app.get('/')
async def home():
    (data / 'loaded').touch()
    return HTMLResponse('<title>Private viewer fixture</title>')


@app.get('/api/human-check')
async def services() -> dict:
    return dict(site_key = None, proof_of_work = None, majsoul_links = True, tenhou_dispatch = False, health = False)


@app.post('/probe')
async def probe(request: Request) -> list[object]:
    return [request.scope['server'][1], request.headers['host'], await request.json()]


@app.websocket('/ws/rooms/test')
async def room(socket: WebSocket) -> None:
    await socket.accept()
    await socket.send_json([socket.scope['server'][1], socket.headers['origin'], await socket.receive_json()])
    await socket.close()


if __name__ == '__main__':
    config = uvicorn.Config(app, host = '127.0.0.1', port = port, lifespan = 'on', log_level = 'error')
    owner = parent_pipes()
    with bound_socket(owner, port) as listener:
        DesktopServer(config, owner).run(sockets = [listener])
