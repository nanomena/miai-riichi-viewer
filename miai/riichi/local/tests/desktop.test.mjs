// SPDX-License-Identifier: CPAL-1.0
//
// The contents of this file are subject to the Common Public Attribution License Version
// 1.0 (the “License”); you may not use this file except in compliance with the License.
// You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
// License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
// been added to cover use of software over a computer network and provide for limited
// attribution for the Original Developer. In addition, Exhibit A has been modified to be
// consistent with Exhibit B.
// Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
// WARRANTY OF ANY KIND, either express or implied. See the License for the specific
// language governing rights and limitations under the License.
// The Original Code is Miai Riichi Viewer.
// The Initial Developer of the Original Code is nanomena.
// All portions of the code written by nanomena are Copyright (c) 2026 nanomena. All Rights
// Reserved.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startViewer } from '../viewer.mjs';

const fixture = fileURLToPath(new URL('./viewer_fixture.py', import.meta.url));

function start(t, port) {
  const data = mkdtempSync(join(tmpdir(), 'viewer test '));
  t.after(() => rmSync(data, { recursive: true }));
  const server = startViewer(fixture, data, join(data, 'models'), String(port));
  return { ...server, recorded: step => existsSync(join(data, step)) };
}

test('the owner opens the warmed application, then waits for its drain', async t => {
  const server = start(t, 0);
  const address = await server.bound;
  try {
    assert.equal(await server.ready(), address);
    assert.ok(server.recorded('warmed'));
    const response = await fetch(address);
    assert.equal(response.status, 200);
    assert.ok(server.recorded('loaded'));
    assert.ok(!server.recorded('drained'));
  } finally {
    assert.equal(server.stop(), server.stop());
    await server.finished;
  }
  assert.ok(server.recorded('drained'));
});

test('a browser reset during navigation leaves the viewer able to drain', async t => {
  const server = start(t, 0);
  const url = new URL(await server.ready());
  try {
    const socket = createConnection({ host: url.hostname, port: Number(url.port) });
    await once(socket, 'connect');
    socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    await once(socket, 'data');
    const closed = once(socket, 'close');
    socket.resetAndDestroy();
    await closed;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    await response.text();
  } finally {
    await server.stop();
  }
  assert.ok(server.recorded('drained'));
});

test('closing during warm-up leaves no process behind', async t => {
  const server = start(t, 0);
  await server.stop();
  assert.ok(server.recorded('drained'));
});

test('an unrelated listener on the same port can never signal readiness', async t => {
  const other = createServer();
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  t.after(() => other.close());
  const server = start(t, other.address().port);
  await assert.rejects(server.ready(), /exited/);
  await assert.rejects(server.finished, /exited/);
  assert.ok(!server.recorded('loaded'));
});
