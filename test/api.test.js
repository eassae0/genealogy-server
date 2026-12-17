import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { openStore } from '../src/store.js';

async function api(t, store = openStore(':memory:')) {
  const server = createApp(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  return async (path, method = 'GET', body, headers = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
    return { status: response.status, data, headers: response.headers };
  };
}

test('serves the seeded genealogy and allows the configured browser origins', async (t) => {
  const request = await api(t);
  assert.deepEqual((await request('/health')).data, { status: 'ok' });
  const { data } = await request('/genealogy');
  assert.equal(data.characters.length, 35);
  assert.equal(data.relations.length, 34);
  const preflight = await request('/relations', 'OPTIONS', undefined, { Origin: 'https://eassae0.github.io' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://eassae0.github.io');
  assert.equal((await request('/health', 'GET', undefined, { Origin: 'https://example.com' })).headers.get('access-control-allow-origin'), null);
});

test('creates, updates and deletes a character and removes their edges', async (t) => {
  const request = await api(t);
  assert.equal((await request('/characters', 'POST', { name: ' ' })).status, 400);
  assert.equal((await request('/characters', 'POST', { name: 'Мох', portrait: 36 })).status, 400);
  const created = await request('/characters', 'POST', { name: ' Мох ' });
  assert.equal(created.status, 201);
  assert.equal(created.data.name, 'Мох');
  assert.equal(created.data.portrait, 5);
  const { id } = created.data;
  assert.equal((await request(`/characters/${id}`, 'PATCH', { description: 'Живёт у ключей.' })).data.description, 'Живёт у ключей.');
  assert.equal((await request(`/characters/${id}`)).data.name, 'Мох');
  assert.equal((await request('/relations', 'POST', { parent: 'ray', child: id })).status, 201);
  assert.equal((await request(`/characters/${id}`, 'DELETE')).status, 204);
  assert.equal((await request(`/characters/${id}`)).status, 404);
  assert.equal((await request('/relations')).data.some(({ child }) => child === id), false);
});

test('rejects invalid edges and accepts deleting a direct edge', async (t) => {
  const request = await api(t);
  const examples = [
    ['spark', 'spark', 'self_relation'],
    ['spark', 'pix', 'duplicate_relation'],
    ['pix', 'spike', 'ancestry_cycle'],
    ['spike', 'pix', 'indirect_relation'],
  ];
  for (const [parent, child, code] of examples) {
    const result = await request('/relations', 'POST', { parent, child });
    assert.equal(result.status, 409);
    assert.equal(result.data.code, code);
  }
  assert.equal((await request('/relations', 'POST', { parent: 'missing', child: 'ray' })).status, 404);
  assert.equal((await request('/relations/spark/pix', 'DELETE')).status, 204);
  assert.equal((await request('/relations/spark/pix', 'DELETE')).status, 404);
});

test('adding an intermediate parent removes a redundant shortcut', async (t) => {
  const request = await api(t);
  const added = await request('/relations', 'POST', { parent: 'pix', child: 'ray' });
  assert.equal(added.status, 201);
  assert.deepEqual(added.data.removedRelations, [{ parent: 'spark', child: 'ray' }]);
  const { data } = await request('/genealogy');
  assert(data.relations.some(({ parent, child }) => parent === 'pix' && child === 'ray'));
  assert(!data.relations.some(({ parent, child }) => parent === 'spark' && child === 'ray'));
});

test('preserves edits and an empty genealogy after reopening SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'genealogy-test-'));
  const file = join(directory, 'tree.sqlite');
  let store;
  try {
    store = openStore(file);
    store.updateCharacter('spark', { name: 'Искорка' });
    store.close();
    store = undefined;
    store = openStore(file);
    assert.equal(store.getCharacter('spark').name, 'Искорка');
    for (const { id } of store.listCharacters()) store.deleteCharacter(id);
    store.close();
    store = undefined;
    store = openStore(file);
    assert.deepEqual(store.getGenealogy(), { characters: [], relations: [] });
  } finally {
    store?.close();
    for (const suffix of ['', '-shm', '-wal']) rmSync(file + suffix, { force: true });
    rmdirSync(directory);
  }
});
