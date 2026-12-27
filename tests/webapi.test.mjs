// web/webapi.js against a fake Jellyfin server and a fake player: node --test tests/webapi.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/webapi.js', import.meta.url), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x)); // values from the vm context have their own prototypes

// 2 h long, resume point at 30:00
const movie = id => ({ Id: id, Name: id, Type: 'Movie', RunTimeTicks: 72e9, UserData: { PlaybackPositionTicks: 18e9 },
  MediaSources: [{ Id: 'src', DefaultSubtitleStreamIndex: 4, MediaStreams: [
    { Type: 'Video', Index: 0 }, { Type: 'Audio', Index: 1, Language: 'de' }, { Type: 'Audio', Index: 2, Language: 'en', IsExternal: true },
    { Type: 'Subtitle', Index: 3, Language: 'en' }, { Type: 'Subtitle', Index: 4, Language: 'de', IsExternal: true, Codec: 'subrip' }] }] });

function load({ windows = false } = {}) {
  const reports = [], requests = [], played = [], timers = new Set(), window = {}, saved = [];
  const quick = { status: 200, entered: false }; // the server's side of Quick Connect
  const net = {}; // bodyFails: the time runs out during the answer; slow: a promise the progress reports wait for
  let position = -1, paused = false;
  function serve(method, path, body) {
    const u = new URL(path, 'http://jf');
    requests.push(u.pathname + u.search);
    if (u.pathname.startsWith('/Sessions/Playing')) {
      reports.push([u.pathname.slice('/Sessions/Playing'.length), body.ItemId, body.PositionTicks / 1e7, ...(body.IsPaused ? ['paused'] : [])]);
      return null;
    }
    if (u.pathname === '/QuickConnect/Initiate') return { Code: '123456', Secret: 's3' };
    if (u.pathname === '/QuickConnect/Connect') return { Authenticated: quick.entered };
    if (u.pathname === '/Users/AuthenticateWithQuickConnect') return { AccessToken: 'new', User: { Id: 'u1', Name: quick.name || 'Me' } };
    if (u.pathname.endsWith('/PlaybackInfo')) return { PlaySessionId: 'ps' };
    if (u.pathname.startsWith('/Items/')) return movie(u.pathname.split('/').pop());
    if (u.pathname === '/Items') return { Items: [{ Id: 'v', Name: 'Holiday', SortName: 'holiday', Type: 'Video' },
      { Id: 'x', Name: 'Holiday: deleted scene', Type: 'Video', ExtraType: 'DeletedScene' }] };
    return {};
  }
  const account = { server: 'http://jf:8096', user: 'me', user_id: 'u1', device_id: 'd1' };
  if (windows) {
    window.pywebview = { api: {
      state: async () => ({ ok: true, data: { ...account, logged_in: true } }),
      http: async (method, path, body) => ({ ok: true, data: serve(method, path, body) }),
      mpv: async p => { played.push(plain(p)); return { ok: true, data: {} }; },
    } };
  } else {
    window.Android = { play: json => played.push(JSON.parse(json)), position: () => position, paused: () => paused, version: () => '1.0' };
  }
  vm.runInContext(source, vm.createContext({
    window, location: { hash: '' }, URL, URLSearchParams, AbortSignal, crypto,
    localStorage: { getItem: () => JSON.stringify({ accounts: [{ ...account, token: 'secret' }] }), setItem: (k, v) => saved.push(JSON.parse(v)) },
    setInterval: f => { const t = { f }; timers.add(t); return t; },
    clearInterval: t => timers.delete(t),
    fetch: async (url, o) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/Progress')) await net.slow;
      const data = serve(o.method, u.pathname + u.search, o.body && JSON.parse(o.body));
      if (net.bodyFails) return { ok: true, status: 200, text: async () => { throw new DOMException('signal timed out', 'TimeoutError'); } };
      if (u.pathname.startsWith('/QuickConnect') && quick.status !== 200) return { ok: false, status: quick.status, text: async () => '' };
      return { ok: true, status: 200, text: async () => data ? JSON.stringify(data) : '' };
    },
  }));
  return {
    api: window.WEBAPI, window, quick, net, saved, reports, requests, played, timers,
    at: ms => { position = ms; },
    pause: on => { paused = on; },
    tick: ms => { position = ms; timers.forEach(t => t.f()); },
  };
}
const play = (app, id = 'a', sub = null) => app.api.play(id, 0, 0, sub, null, 0);

test('Android: position 0 or -1 never reaches the server', async () => {
  const app = load();
  assert.equal((await play(app)).ok, true);
  app.tick(-1); app.tick(0); // still loading
  app.tick(3_000_000);
  await app.window.onPlayerResult(-1); // closed by itself without a position
  assert.deepEqual(app.reports, [['', 'a', 1800], ['/Progress', 'a', 3000], ['/Stopped', 'a', 3000]]);
  assert.equal(app.timers.size, 0);
});

test('Android: a video that never starts keeps the resume point', async () => {
  const app = load();
  await play(app);
  await app.window.onPlayerResult(0);
  assert.deepEqual(app.reports.at(-1), ['/Stopped', 'a', 1800]);
});

test('Android: a double tap starts one player', async () => {
  const app = load();
  await Promise.all([play(app), play(app)]);
  assert.equal(app.played.length, 1);
  assert.equal(app.timers.size, 1);
});

test('Android: another title while one plays ends the first one where it was', async () => {
  const app = load();
  await play(app, 'a');
  app.at(2_000_000);
  await play(app, 'b');
  assert.deepEqual(app.reports, [['', 'a', 1800], ['/Stopped', 'a', 2000], ['', 'b', 1800]]);
  assert.equal(app.timers.size, 1);
  await app.window.onPlayerResult(2_500_000);
  assert.deepEqual(app.reports.at(-1), ['/Stopped', 'b', 2500]);
});

test('Android: a pause is reported', async () => {
  const app = load();
  await play(app);
  app.pause(true);
  app.tick(2_000_000);
  await app.window.onPlayerResult(2_000_000);
  assert.deepEqual(app.reports.slice(1), [['/Progress', 'a', 2000, 'paused'], ['/Stopped', 'a', 2000]]);
});

test('Android: a slow progress report never arrives after the end', async () => {
  const app = load();
  let go; app.net.slow = new Promise(r => { go = r; });
  await play(app);
  app.tick(2_000_000);
  const end = app.window.onPlayerResult(2_005_000);
  setTimeout(go, 20);
  await end;
  assert.deepEqual(app.reports.map(r => r[0]), ['', '/Progress', '/Stopped']);
});

test('time running out during the answer counts as unreachable', async () => {
  const app = load();
  app.net.bodyFails = true;
  assert.equal((await app.api.libraries()).code, 'unreachable');
});

test('tracks: mpv numbers, the server\'s default subtitle, no token in addresses', async () => {
  const app = load();
  const st = plain((await app.api.tracks('a', 0)).data);
  assert.deepEqual([st.a, st.s, st.sd], [['de'], ['en', 'de', 'Off'], 1]); // external audio is not offered
  await play(app);
  const p = app.played[0];
  assert.deepEqual([p.vid, p.aid, p.sid], ['1', '1', '2']);
  assert.equal(p.subs.length, 1);
  assert.doesNotMatch(JSON.stringify(p), /secret|api_key/);
  await play(app, 'b', 2); // 'Off'
  assert.equal(app.played[1].sid, 'no');
});

test('lists: home videos are asked for, bonus clips are left out', async () => {
  const app = load();
  const { data } = await app.api.search('holiday');
  assert.match(app.requests.at(-1), /IncludeItemTypes=Movie%2CSeries%2CVideo/);
  assert.deepEqual(plain(data.map(x => [x.name, x.sort, x.type])), [['Holiday', 'holiday', 'movie']]);
});

test('Windows: the shell gets paths and the report, and sends the reports itself', async () => {
  const app = load({ windows: true });
  assert.equal((await play(app)).ok, true);
  const p = app.played[0];
  assert.equal(p.start, 1800);
  [p.path, ...p.subs].forEach(x => assert.match(x, /^\/Videos\/a\//));
  assert.equal(p.report.ItemId, 'a');
  assert.deepEqual(app.reports, []);
});

test('a sign-in answer without a token is an error', async () => {
  const r = await load().api.login('http://jf:8096', 'other', 'pw');
  assert.deepEqual([r.ok, r.code], [false, 'auth']);
});

test('Quick Connect: signs in once the code has been entered', async () => {
  const app = load();
  assert.equal((await app.api.quick_start('http://jf:8096/')).data, '123456');
  assert.equal((await app.api.quick_poll()).data, false);
  assert.equal(app.saved.length, 0);
  app.quick.entered = true;
  assert.equal((await app.api.quick_poll()).data, true);
  const { accounts, active } = app.saved.at(-1); // 'Me' is the known account 'me': updated, not added
  assert.deepEqual([accounts.length, active, accounts[0].token, accounts[0].user_id], [1, 0, 'new', 'u1']);
  assert.notEqual(accounts[0].device_id, 'd1'); // the one the code was asked for with
  assert.equal((await app.api.quick_poll()).code, 'quick_expired'); // used up
});

test('Quick Connect: another user becomes a second, active account', async () => {
  const app = load();
  Object.assign(app.quick, { entered: true, name: 'Other' });
  await app.api.quick_start('http://jf:8096');
  await app.api.quick_poll();
  const { accounts, active } = app.saved.at(-1);
  assert.deepEqual([accounts.map(a => a.user), active], [['me', 'Other'], 1]);
});

test('Quick Connect: switched off and expired have their own messages', async () => {
  const app = load();
  await app.api.quick_start('http://jf:8096');
  app.quick.status = 404;
  assert.equal((await app.api.quick_poll()).code, 'quick_expired');
  app.quick.status = 401;
  assert.equal((await app.api.quick_start('http://jf:8096')).code, 'quick_off');
});
