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
"""Private package installation and the assembled offline server with constructed model owners."""

import asyncio
from contextlib import contextmanager, ExitStack
from dataclasses import replace
import hashlib
from itertools import count
import json
import socket
from threading import Barrier
import time
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from miai.riichi.tests.table_fakes import fixed_branch_deal
from miai.requests.middleware import RequestLogMiddleware
from miai.riichi.local.records import LocalSender
from miai.riichi.local import __main__ as viewer, packages
from miai.riichi.local.desktop import bound_socket, desktop_server
from miai.riichi.tables import TableService
from riichi_runtime.seats.decision import SeatConflict, StaleRequest, UnknownSeat
from riichi_runtime.seats.service import SeatService
from riichi_runtime.seats.layout import seat_bytes
from riichi_runtime.game.seat_layout import MAX_SNAPSHOT_BYTES, MAX_ACTION_BYTES
from riichi_runtime.game.mjai_tiles import rules_action, table_reaction
from miai.riichi.tests.seat_process import EventCodec, Seats
from miai.riichi.tests.table_fakes import QUICK, seeded_deal
from miai.riichi.tests.table_seats import simulation
from miai.riichi.tests.test_contract import play_the_hand
from miai.riichi.miai_seats import seat_budget
from miai.riichi.seat_worker import SeatErrors
from miai.server.seats.admission import CachePriority, CACHE_IDLE_SECONDS, IDLE_SECONDS, ORIGINS, SeatAdmission
from miai.riichi.tests.outcomes import FixedReviewModel, library
from miai.riichi.action_examples import sanma_record
from miai.riichi.worker.warmup import SAMPLES
from miai.riichi.tests.test_review_findings import position
from miai.riichi.worker.pools import ReviewModel
from miai.server.protocol import identity_for
from miai.server.lifecycle import GameServer
from miai.server.main import install_lifespan

def app_for_test(game: GameServer):
    install_lifespan(game)
    return game.app



def test_offline_model_set_is_installed_atomically_and_checked_on_reopen(tmp_path, monkeypatch):
    source, data = tmp_path / 'source', tmp_path / 'data'
    source.mkdir()
    config = packages.settings(data, data / 'models', '2612')
    assert config['mikiri_bots']['4']['H'] == '4H'
    assert set(config['mikiri_models']) == {'3', '4', '4H'}
    digests = {}
    for players, filename in config['mikiri_models'].items():
        body = f'constructed package for {players}'.encode()
        (source / filename).write_bytes(body)
        digests[players] = hashlib.sha256(body).hexdigest()
    inspected = []
    monkeypatch.setattr(packages, 'packages', lambda config: inspected.append(config["mikiri_models"]))
    with pytest.raises(ValueError, match = 'Wrong digest'):
        packages.install(data, source, {**digests, '4': '0' * 64}, '2612b')
    assert not config['checkpoint'].exists() and not inspected
    packages.install(data, source, digests, '2612b')
    expected = json.loads((config['checkpoint'] / 'sha256.json').read_text())
    profile = tmp_path / 'profile'
    opened = packages.installed(profile, data / 'models')
    assert opened['bot_version'] == '2612b'
    assert opened['database'] == profile / 'library' / 'riichi.sqlite'
    assert opened['comparisons'] == profile / 'comparisons.json'
    assert opened['checkpoint'] == data / 'models'
    assert inspected == [config["mikiri_models"]] * 2
    (config['checkpoint'] / config['mikiri_models']['3']).write_bytes(b'corrupt')
    with pytest.raises(ValueError, match = 'Wrong digest'):
        packages.verify(config, expected)


@pytest.mark.parametrize('fail', [False, True])
def test_distinct_packages_load_together_and_close_once(tmp_path, monkeypatch, fail):
    from miai.riichi.pool_descriptor import load_models
    from riichi_runtime.game.mikiri_model import MikiriModel
    from riichi_runtime.game.table_rules import TABLES

    config = packages.settings(tmp_path, tmp_path / 'models', '2612')
    keys = {filename: key for key, filename in config['mikiri_models'].items()}
    together = Barrier(len(keys), timeout = 5)
    closed = []

    def load(path, *, library, with_outcome):
        key = keys[path.name]
        together.wait()
        if fail and key == '3':
            raise ValueError('broken model')
        players = int(key[0])
        return SimpleNamespace(players = players, identity = SimpleNamespace(encoding = TABLES[players].encoding),
                               close = lambda: closed.append(key))

    monkeypatch.setattr(MikiriModel, 'load', load)
    with ExitStack() as handles:
        if fail:
            with pytest.raises(ValueError, match = 'broken model'):
                load_models(config, handles, with_outcome = "available")
        else:
            models = load_models(config, handles, with_outcome = "available")
            assert models[3, 'A'] is models[3, 'C']
            assert models[4, 'A'] is models[4, 'C']
            assert models[4, 'A'] is not models[4, 'H']
        assert closed == []
    assert closed == (['4H', '4'] if fail else ['4H', '4', '3'])


class ProjectedEvents(EventCodec):
    """Choose a legal move from real native projections with no checkpoint."""

    layout = replace(EventCodec.layout, snapshot_bytes = MAX_SNAPSHOT_BYTES, action_bytes = MAX_ACTION_BYTES)

    def read(self, state, cache, prepared, *, ends_at = None):
        players = state.events[0]['num_players']
        projector = library().new_projector(players = players, seat = state.settings['seat'],
            east_only = state.settings['east'], bot = state.settings['bot'])
        try:
            frame = None
            for event in state.events:
                frame = projector.apply(event)
            choices = [] if frame is None else [action for _, action in frame.actions if action['type'] != 'reach_dahai']
            event = max(choices, key = rules_action) if choices else dict(type = 'none')
            return dict(event = table_reaction(event), native_action = int(rules_action(event)) if choices else None,
                        riichi_discard = None)
        finally:
            projector.close()


class ProjectedSeats(Seats):
    def __init__(self, storage, directory):
        self.directory = directory
        self.service = SeatService(ProjectedEvents(), storage = storage)
        self.seats = {n: SimpleNamespace(storage = storage, identity = None, model = SimpleNamespace(
            players = n, library = library(), layout = ProjectedEvents.layout)) for n in (3, 4)}


@pytest.fixture
def viewer_server(tmp_path, monkeypatch):
    from riichi_runtime.game.review import review, review_prepared

    hashes = {}
    owners = []

    def load_models(config, stack, *, with_outcome):
        assert with_outcome == "available"
        from miai.riichi.model_packages import bindings

        pair = {n: FixedReviewModel(n) for n in (3, 4)}
        models = {route: pair[route[0]] for route, _ in bindings(config)}
        for players, bot in models:
            hashes.setdefault(str(players), {})[bot] = str(players) * 64
        owners.append(models)
        stack.callback(owners.remove, models)
        return models

    def analysis(models, handles):
        assert models is owners[0]

        def forward(prepared, *, map_hands):
            model = models[prepared.players, prepared.bot]
            return review_prepared(prepared, model, map_hands = map_hands)
        def reviewer(game, seat, bot):
            return review(game, seat, models[len(game.names), bot], bot = bot)
        return ReviewModel(hashes, library(), reviewer, forward, simulation(), lambda: None, handles.pop_all().close)

    def seats(config, models, storage, resources):
        assert models is owners[0]
        size = seat_bytes(ProjectedEvents.layout)
        budget = seat_budget(config, {key: SimpleNamespace(seat_bytes = size) for key in models})
        assert budget['processes'] == 2 and budget['extra_calls'] == 0
        admission = SeatAdmission(storage, **budget, priority = CachePriority.RESERVED_SHARES,
                                  internal_reserve_seats = config['internal_reserve_seats'])
        return SimpleNamespace(admission = admission, hashes = hashes, errors = SeatErrors(StaleRequest, UnknownSeat, (SeatConflict,)),
            seats = {origin: ProjectedSeats(owner, tmp_path) for origin, owner in storage.items()},
            warm_up = lambda worker: None, close = lambda: None)

    def warm(service):
        service.deal = seeded_deal(1, 20261117)
        service.pace = QUICK

    monkeypatch.setattr(viewer, 'load_models', load_models)
    monkeypatch.setattr(viewer, 'assemble_review_model', analysis)
    monkeypatch.setattr(viewer, 'assemble_seat_model', seats)
    monkeypatch.setattr(TableService, 'warm_up', warm)
    rooms = iter(['OPENED', 'BRANCH', 'THIRDS'])
    monkeypatch.setattr('miai.riichi.tables.random_room_code', lambda: next(rooms))
    frontend = tmp_path / 'dist'
    (frontend / 'assets').mkdir(parents = True)
    icons = frontend / 'media' / 'riichi'
    icons.mkdir(parents = True)
    (icons / 'favicon.ico').write_bytes(b'local icon')
    (frontend / 'index.html').write_text('<html><head></head><body>constructed page</body></html>')
    sequence = count(1)

    @contextmanager
    def opened():
        sender = LocalSender(random_bytes = lambda size: next(sequence).to_bytes(size, 'big'))
        with viewer.application(packages.settings(tmp_path, tmp_path / 'models', '2612'), sender, frontend) as server:
            assert len(owners) == 1
            yield server, sender
            assert not server.app.state.reviews.publisher.readers
            assert len(owners) == 1
        assert not owners

    return opened


@pytest.fixture
def local_page(viewer_server):
    @contextmanager
    def opened():
        with viewer_server() as (server, sender):
            app = app_for_test(server)
            app.add_middleware(RequestLogMiddleware, service = 'riichi', sender = sender)
            with TestClient(app, headers = {"user-agent": "Mozilla/5.0 (X11; Linux x86_64)"}) as page:
                assert 'constructed page' in page.get('/play').text
                app.state.gateway.branch_deal = fixed_branch_deal
                yield page

    return opened


def test_desktop_owner_receives_the_local_viewer_only_after_listening(viewer_server, monkeypatch):
    together = Barrier(2, timeout = 5)
    warmed = []
    assemble = viewer.assemble_review_model

    def checked(models, handles):
        analysis = assemble(models, handles)

        def reviewer(hand, seat, bot):
            together.wait()
            result = analysis.reviewer(hand, seat, bot)
            warmed.append(len(hand.names))
            return result

        return replace(analysis, reviewer = reviewer)

    monkeypatch.setattr(viewer, 'assemble_review_model', checked)

    async def run():
        owner, child = socket.socketpair()
        with owner, child, viewer_server() as (game, _):
            pipes = child.fileno(), child.fileno()
            server = desktop_server(game, pipes, 0)
            with bound_socket(pipes, 0) as listener:
                async with asyncio.TaskGroup() as group:
                    group.create_task(server.serve(sockets = [listener]))
                    reader, writer = await asyncio.open_connection(sock = owner)
                    try:
                        port = int.from_bytes(await reader.readexactly(2), 'big')
                        assert await reader.readexactly(1) == b'R'
                        assert sorted(warmed) == [3, 4]
                        response, request = await asyncio.open_connection('127.0.0.1', port)
                        request.write(b'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
                        await request.drain()
                        reply = await response.read()
                        request.close()
                        await request.wait_closed()
                        assert reply.startswith(b'HTTP/1.1 200') and b'constructed page' in reply
                    finally:
                        writer.close()
                        await writer.wait_closed()
            assert server.should_exit
    asyncio.run(run())


def receipt_result(page, response):
    assert response.status_code == 202, response.text
    deadline = time.monotonic() + 5
    while True:
        result = page.get('/api/commands', headers = {'X-Miai-Receipt': response.json()['receipt']})
        if result.status_code != 202:
            assert result.status_code == 200, result.text
            return result.json()
        assert time.monotonic() < deadline
        time.sleep(.01)


def test_viewer_serves_editor_receipt_through_local_workers_after_restart(local_page, tmp_path):
    with local_page() as page:
        response = page.post('/api/edits/check', json = dict(seat = 0, east = True, events = position()))
        assert receipt_result(page, response) == dict(conflict = None)
    with local_page() as page:
        assert receipt_result(page, response) == dict(conflict = None)
    assert (tmp_path / 'library' / 'riichi.sqlite').is_file()
    assert list((tmp_path / 'logs' / 'requests').glob('*/*.jsonl'))


def finished_review(page, asked):
    assert asked.status_code == 200, asked.text
    route = f"/api/reviews/{asked.json()['id']}"
    deadline = time.monotonic() + 7
    while (result := page.get(route).json())['status'] != 'done':
        assert result['status'] in ('queued', 'running') and time.monotonic() < deadline, result
        time.sleep(.01)
    return route, result['review']


@pytest.mark.parametrize('players', [3, 4])
def test_offline_table_hand_and_review(local_page, players, tmp_path):
    with local_page() as page:
        assert page.get('/api/bot').json() == dict(backend = 'mikiri', version = '2612')
        revision = save_models(tmp_path, players, [entry(dict(protocol = 'integrated'), ['play', 'review'], 'balanced')])
        opened = receipt_result(page, page.post('/api/local/rooms', json = dict(
            revision = revision, index = 0, request = dict(
                mode = f'1h-{players - 1}b', east = False, single = True, style = 'balanced', display_name = 'P'))))
        room = f"/rooms/{opened['room_id']}"
        token = opened['your_token']
        # The dealer has already acted. A restart drops every bot's MemoryStorage.
        with page.websocket_connect('/ws' + room) as connection:
            connection.send_json(dict(type = 'hello', player_token = token, protocol = identity_for('riichi')))
            decision = connection.receive_json()
            while not decision['view']['options']:
                decision = connection.receive_json()
            assert decision['view']['turn'] > 0
    with local_page() as page:
        steps = play_the_hand(page, opened['room_id'], token)
        assert steps[0]['view']['turn'] == decision['view']['turn']
        assert steps[0]['view']['options'] == decision['view']['options']
        assert steps[-1]['view']['over']
        assert receipt_result(page, page.post('/api' + room + '/leave', json = dict(player_token = token))) == {'state': 'over'}
        log = sanma_record() if players == 3 else json.loads(SAMPLES[1].read_text())
        log['log'] = log['log'][:1]
        asked = page.post('/api/reviews', json = dict(log = log, seat = 0, mode = 'balanced'))
        route, reviewed = finished_review(page, asked)
        assert len(reviewed['names']) == players
        record = page.get(route.replace('/api/reviews/', '/api/review-logs/')).json()
        assert set(record) == {'log', 'seat', 'mode'}
        assert record['seat'] == 0 and record['mode'] == 'balanced'
        from riichi_runtime.game.tenhou6 import read_tenhou6
        assert read_tenhou6(record['log']).events == reviewed['events']
        assert [hand[-1] for hand in record['log']['log']] == reviewed['results']
        _, comparison = finished_review(page, page.post('/api/reviews', json = dict(record, mode = 'first')))
        assert comparison['mode'] == 'first'
        for field in ('seat', 'east', 'events', 'results'):
            assert comparison[field] == reviewed[field]
        branch = dict(at = reviewed['decisions'][0]['at'] + 1, belief = 'recorded-wall')
        _, simulated = finished_review(page, page.post(route + '/simulate', json = branch))
        assert len(simulated['names']) == players
        taken = receipt_result(page, page.post(route + '/take-over', json = branch))
        assert taken['room_id'] == 'BRANCH'
        closed = page.post('/api/rooms/BRANCH/leave', json = dict(player_token = taken['your_token']))
        assert receipt_result(page, closed) == dict(state = 'closed')
    with local_page() as page:
        assert page.get(route).json()['review'] == reviewed
        assert list((tmp_path / 'library' / 'reviews').glob('*.json.gz'))


def test_viewer_reports_only_its_configured_home_services(local_page):
    with local_page() as page:
        for route in ('/stats', '/api/stats', '/debug', '/health', '/internal/health', '/api/tenhou/dispatches'):
            assert page.get(route).status_code == 404
        dispatches = page.app.state.tables.seats.dispatches
        assert dispatches.promised_seats() == 0
        with page.app.state.backend.jobs.database.write_transaction() as conn:
            assert dispatches.promised_seats_in(conn, now = 0.) == 0
            assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name='tenhou_dispatches'").fetchall()
        fetch = page.app.state.backend.jobs.pool_descriptor('fetch')['state']['fetch']
        assert fetch['kept'] == {} and fetch['probe_slots'] == {} and fetch['majsoul'] is None
        version = page.get('/api/bot').json()['version']
        assert page.get('/media/riichi/favicon.ico').content == b'local icon'
        for url in ('/', '/play', '/settings'):
            entry = page.get(url).text
            assert '<meta name="miai-viewer" content="local">' in entry
            assert f'<meta name="miai-model-version" content="{version}" data-players="3 4">' in entry
        assert page.get('/api/human-check').json() == dict(
            site_key = None, majsoul_links = False, tenhou_dispatch = False, health = False)


def test_local_collector_expires_idle_memory_and_retains_recent_seats(local_page, monkeypatch):
    from riichi_runtime.seats import storage
    from threading import Event

    expired, cached, recent = ('1' * 32, '2' * 32, '3' * 32)
    owners = []
    original = storage.MemoryStorage

    def create():
        owner = original()
        for seat, idle in ((expired, IDLE_SECONDS), (cached, CACHE_IDLE_SECONDS), (recent, 0)):
            with owner.start(seat, layout = EventCodec.layout) as record:
                record.last_used -= idle
                with record.cache(layout = EventCodec.layout) as cache:
                    cache.clear()
        owners.append(owner)
        return owner

    collected = Event()
    results = {}
    collect = viewer.collect_seats

    def record(storages, database, room_seats):
        results.update(collect(storages, database, room_seats))
        collected.set()

    monkeypatch.setattr(storage, 'MemoryStorage', create)
    monkeypatch.setattr(viewer, 'collect_seats', record)
    monkeypatch.setattr(viewer, 'GC_SECONDS', .01)
    with local_page():
        assert collected.wait(2)
        assert len(owners) == len(ORIGINS)
        for owner in owners:
            assert {seat.seat_id: seat.cached for seat in owner.list()} == {cached: False, recent: True}


def test_local_model_pair_released_on_seat_binding_failure(viewer_server, monkeypatch):
    events = []

    def load(config, handles, *, with_outcome):
        for players in (3, 4):
            handles.callback(events.append, players)
        return {3: object(), 4: object()}

    def bind(models, handles):
        return SimpleNamespace(close = handles.pop_all().close)

    def fail(config, models, storage, resources):
        raise RuntimeError('seat setup failed')

    monkeypatch.setattr(viewer, 'load_models', load)
    monkeypatch.setattr(viewer, 'assemble_review_model', bind)
    monkeypatch.setattr(viewer, 'assemble_seat_model', fail)
    with pytest.raises(RuntimeError, match = 'seat setup failed'), viewer_server():
        pytest.fail('Startup should have failed')
    assert events == [4, 3]


def save_models(directory, players, items):
    path = directory / 'comparisons.json'
    path.write_text(json.dumps({3: [], 4: [], players: items}))
    return hashlib.sha256(path.read_bytes()).hexdigest()


def entry(slot, roles, mode = 'custom'):
    return dict(label = 'Test', slot = slot, mode = mode, roles = roles)
