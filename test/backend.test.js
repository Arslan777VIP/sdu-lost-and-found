const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, unlink, rmdir } = require('node:fs/promises');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const sharp = require('sharp');

test('existing listings, photos, profile and private handover messaging', { timeout: 20000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sdu-backend-'));
  const database = join(folder, 'test.sqlite');

  const legacy = new DatabaseSync(database);
  legacy.exec(LEGACY_SCHEMA);
  legacy.close();

  const server = spawn(process.execPath, ['--experimental-sqlite', 'server.js'], {
    cwd: join(__dirname, '..'),
    env: { ...process.env, PORT: '0', LOST_FOUND_DB: database },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const stopped = once(server, 'close');
  t.after(async () => {
    server.kill();
    await stopped;
    await unlink(database);
    await rmdir(folder);
  });
  const [ready] = await once(server.stdout, 'data');
  const base = new URL(ready.toString().trim().split(' ').at(-1));

  async function request(path, status, options = {}) {
    const { method = 'GET', data, cookie, image, type } = options;
    const headers = {};
    if (cookie) {
      headers.Cookie = cookie;
    }
    if (type || data) {
      headers['Content-Type'] = type || 'application/json';
    }
    const response = await fetch(new URL(path, base), {
      method, headers, body: image ?? (data && JSON.stringify(data))
    });
    assert.equal(response.status, status, method + ' ' + path);
    if (response.headers.get('content-type')?.startsWith('image/')) {
      return Buffer.from(await response.arrayBuffer());
    }
    return { ...(await response.json()), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  const board = await request('/api/items', 200);
  assert.equal(board.items[0].title, 'Legacy umbrella');
  assert.equal(board.items[0].photo_url, null);
  await request('/api/profile', 401);
  const password = 'test-password';
  async function register(name) {
    return request('/api/register', 201, { method: 'POST', data: { name, email: name + '@example.test', password } });
  }
  const [author, claimant, guest] = await Promise.all(['author', 'claimant', 'guest'].map(register));
  const secondAuthorSession = await request('/api/login', 200, {
    method: 'POST', data: { email: 'author@example.test', password }
  });
  await request('/api/profile', 200, { cookie: author.cookie, method: 'PATCH', data: { name: 'New name' } });
  const me = (await request('/api/session', 200, { cookie: secondAuthorSession.cookie })).user;
  assert.deepEqual(Object.keys(me).sort(), ['email', 'id', 'name']);
  assert.equal(me.name, 'New name');

  const options = { cookie: author.cookie, method: 'POST', data: {
    title: 'Black umbrella', category: 'Другое', location: 'Library', description: 'Near the front doors.', kind: 'found'
  } };
  const { item } = await request('/api/items', 201, options);
  const itemPath = '/api/items/' + item.id;
  await request(itemPath, 403, { ...options, cookie: guest.cookie, method: 'PATCH' });
  await request(itemPath, 200, { ...options, method: 'PATCH' });
  const photo = itemPath + '/photo';
  const makeImage = format => sharp({ create: { width: 3, height: 3, channels: 3, background: 'blue' } })
    .toFormat(format).toBuffer();
  const jpeg = await makeImage('jpeg');
  const upload = { method: 'PUT', cookie: author.cookie, type: 'image/jpeg', image: jpeg };
  await request(photo, 401, { ...upload, cookie: undefined });
  await request(photo, 403, { ...upload, cookie: guest.cookie });
  await request(photo, 400, { ...upload, image: Buffer.from('not a photo') });
  await request(photo, 400, { ...upload, image: await makeImage('png') });
  await request(photo, 413, { ...upload, image: Buffer.alloc(5 * 1024 * 1024 + 1) });
  const avatar = (await request('/api/profile/avatar', 200, upload)).avatar_url;
  assert.equal((await request('/api/profile', 200, { cookie: author.cookie })).avatar_url, avatar);
  assert.equal((await sharp(await request(avatar, 200, { cookie: author.cookie })).metadata()).format, 'jpeg');
  await request(avatar, 401);
  await request(avatar, 404, { cookie: guest.cookie });
  await request('/api/profile/avatar', 200, { method: 'DELETE', cookie: author.cookie, data: {} });
  await request(avatar, 404, { cookie: author.cookie });
  const firstPhoto = (await request(photo, 200, upload)).photo_url;
  assert.equal((await sharp(await request(firstPhoto, 200)).metadata()).format, 'jpeg');
  const secondPhoto = (await request(photo, 200, { ...upload, type: 'image/png', image: await makeImage('png') })).photo_url;
  await request(firstPhoto, 404);
  const thirdPhoto = (await request(photo, 200, { ...upload, type: 'image/webp', image: await makeImage('webp') })).photo_url;
  await request(secondPhoto, 404);
  assert.equal((await request('/api/profile', 200, { cookie: author.cookie })).items[0].photo_url, thirdPhoto);
  await request(photo, 200, { method: 'DELETE', cookie: author.cookie, data: {} });
  await request(thirdPhoto, 404);
  const disposable = (await request('/api/items', 201, options)).item;
  const disposablePhoto = (await request('/api/items/' + disposable.id + '/photo', 200, upload)).photo_url;
  await request('/api/items/' + disposable.id, 200, { method: 'DELETE', cookie: author.cookie, data: {} });
  await request(disposablePhoto, 404);

  const { claim } = await request(itemPath + '/claims', 201, {
    method: 'POST', data: { proof: 'The handle is striped.' }, cookie: claimant.cookie
  });
  const claimPath = '/api/claims/' + claim.id;
  const chat = claimPath + '/messages';
  await request(chat, 401);
  await request(chat, 403, { cookie: claimant.cookie });
  await request(claimPath, 200, {
    method: 'PATCH', cookie: author.cookie, data: { status: 'accepted', meeting_note: 'Library at 2 PM.' }
  });
  for (const method of ['GET', 'POST']) {
    await request(chat, 403, { method, cookie: guest.cookie, data: method === 'POST' ? { text: 'Hello' } : undefined });
  }
  const profile = await request('/api/profile', 200, { cookie: claimant.cookie });
  assert.equal(profile.items.length, 0);
  assert.equal(profile.claims[0].id, claim.id);
  const first = (await request(chat, 201, { method: 'POST', cookie: author.cookie, data: { text: 'I am here.' } })).message;
  const second = (await request(chat, 201, { method: 'POST', cookie: claimant.cookie, data: { text: 'On my way.' } })).message;
  assert.equal(first.sender_id, author.user.id);
  assert.match(second.created_at, /Z$/);
  const update = await request(chat + '?after=' + first.id, 200, { cookie: author.cookie });
  assert.deepEqual(update.messages, [second]);
  assert.equal(update.next_after, second.id);
  assert.equal(update.read_only, false);
  await request(claimPath + '/received', 403, { method: 'PATCH', cookie: author.cookie, data: {} });
  await request(claimPath + '/received', 200, { method: 'PATCH', cookie: claimant.cookie, data: {} });
  await request(chat, 409, { method: 'POST', cookie: author.cookie, data: { text: 'Thanks!' } });
  const history = await request(chat, 200, { cookie: claimant.cookie });
  assert.equal(history.read_only, true);
  assert.deepEqual(history.messages, [first, second]);
  assert.equal((await request('/api/items', 200)).items[0].status, 'closed');
});

const LEGACY_SCHEMA = [
  'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL);',
  "CREATE TABLE items (id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, category TEXT NOT NULL, location TEXT NOT NULL, description TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('found', 'lost')), status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
  "INSERT INTO users VALUES (1, 'Existing author', 'legacy@example.test', '', '');",
  "INSERT INTO items (author_id, title, category, location, description, kind) VALUES (1, 'Legacy umbrella', 'Другое', 'Library', 'An existing listing.', 'found');"
].join('\n');
