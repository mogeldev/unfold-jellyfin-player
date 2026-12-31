// web/app.js in a real browser (Edge, headless) with the data of web/mock.js: node --test tests/app.test.mjs
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EDGE = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].map(d => join(d || '', 'Microsoft/Edge/Application/msedge.exe')).find(existsSync);
const PAGE = new URL('../web/index.html', import.meta.url).href;
const wait = ms => new Promise(r => setTimeout(r, ms));
let edge, dir, ws, n = 0;
const answers = new Map();

function send(method, params = {}) {
  return new Promise((res, rej) => { answers.set(++n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
}
// Runs code in the page and returns its value; `return` works, `wait(ms)` and `$` (querySelector) are there
async function page(code) {
  const { result, exceptionDetails: e } = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true,
    expression: `(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)), $ = s => document.querySelector(s); ${code} })()` });
  if (e) throw new Error(e.exception?.description || e.text);
  return result.value;
}
const KEYS = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13 };
async function press(...keys) {
  for (const key of keys) {
    const k = { key, code: key, windowsVirtualKeyCode: KEYS[key], ...(key === 'Enter' ? { text: '\r' } : {}) };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    await wait(80);
  }
}

before(async () => {
  assert.ok(EDGE, 'Microsoft Edge not found');
  dir = mkdtempSync(join(tmpdir(), 'unfold-test-'));
  edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--window-size=960,540', '--no-first-run', 'about:blank']);
  const file = join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !existsSync(file); i++) await wait(100);
  await wait(200);
  const port = readFileSync(file, 'utf8').split('\n')[0];
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  ws.onmessage = m => {
    const d = JSON.parse(m.data), a = answers.get(d.id);
    if (a) { answers.delete(d.id); d.error ? a.rej(new Error(d.error.message)) : a.res(d.result); }
  };
});
after(async () => {
  await send('Browser.close').catch(() => {});
  if (edge.exitCode === null) await new Promise(r => edge.once('exit', r));
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
beforeEach(async () => {
  await send('Page.navigate', { url: `${PAGE}?${n}#mock` }); // another query: a new page each time
  for (let i = 0; i < 100; i++) {
    if (await page(`return !!window.MOCK && !!$('[data-lib]')`).catch(() => false)) return;
    await wait(50);
  }
  throw new Error('the page did not start');
});

// Loads the page as on Windows: with a window that follows the columns, so without the touch layout and remote control
async function desktop() {
  await send('Page.enable'); // the script below is ignored without it
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source:
    `let m; Object.defineProperty(window, 'MOCK', { get: () => m, set: v => { m = v; m.fit_window = async () => ({ ok: true }); } });` });
  await send('Page.navigate', { url: `${PAGE}?${n}#mock` });
  for (let i = 0; i < 100 && !await page(`return !!window.MOCK?.fit_window && !!$('[data-lib]')`).catch(() => false); i++) await wait(50);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  assert.equal(await page(`return document.documentElement.classList.contains('touch')`), false);
}
// A held key: the first press and its repeats, faster than the server answers
async function holdKey(key, times) {
  for (let i = 0; i < times; i++) await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: KEYS[key], autoRepeat: i > 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: KEYS[key] });
}

test('keyboard: a held arrow key moves at once and opens only where it stops', async () => {
  await desktop();
  await page(`$('[data-lib="0"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    window.asked = []; const detail = MOCK.detail; MOCK.detail = async id => { asked.push(id); await wait(300); return detail(id); };`);
  await holdKey('ArrowDown', 5);
  assert.equal(await page(`return $('.c2 .item.on').dataset.item`), '5'); // before any answer
  await page(`window.played = null; MOCK.play = async id => { played = id; return { ok: true, data: {} }; }`);
  await press('Enter'); // column 5 still shows the old title
  assert.equal(await page(`return played`), null);
  const r = await page(`await wait(700); return { on: $('.c2 .item.on').dataset.item, shown: $('.c3 h1').textContent, asked }`);
  assert.deepEqual(r, { on: '5', shown: 'Metropolis', asked: ['m:Blade Runner', 'm:Metropolis'] });
  await press('Enter');
  assert.equal(await page(`return played`), 'm:Metropolis');
});

test('keyboard: when a title does not open, the highlight goes back to the one that is shown', async () => {
  await desktop();
  await page(`$('[data-lib="0"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    MOCK.detail = async () => ({ ok: false, code: 'unreachable', params: { reason: 'x' } });`);
  await press('ArrowDown');
  assert.deepEqual(await page(`return [...document.querySelectorAll('.c2 .item.on')].map(x => x.dataset.item)`), ['0']);
});

test('keyboard: episodes can be held through too', async () => {
  await desktop();
  await page(`$('[data-lib="1"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    const tracks = MOCK.tracks; MOCK.tracks = async (...a) => { await wait(200); return tracks(...a); };`);
  await press('ArrowRight');
  await holdKey('ArrowDown', 4);
  assert.deepEqual(await page(`await wait(700); return [$('.c4 .item.on').dataset.ep, $('.c5 h1').textContent]`), ['1.8', 'S2E9 · Episode 9']);
});

test('keyboard: tracks are marked with the arrows, picked with Enter, played with Enter again', async () => {
  await desktop();
  await page(`$('[data-lib="0"]').click(); await wait(100); $('[data-item="3"]').click(); await wait(100);
    window.played = null; MOCK.play = async (id, v, a, s, c, ver) => { played = [v, a, s, ver]; return { ok: true, data: {} }; }`); // Dune: two versions
  const at = () => page(`return $('.c5 .at')?.dataset.st`);
  await press('ArrowRight', 'ArrowDown', 'ArrowDown');
  assert.equal(await at(), 'ver.1');
  await press('Enter');
  assert.deepEqual(await page(`return [$('.c5 [data-st^=ver].on').dataset.st, played]`), ['ver.1', null]);
  assert.equal(await at(), 'ver.1'); // the whole page was drawn again
  await press('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'); // past the video tracks, which stay as they are
  assert.equal(await at(), 'a.1');
  await press('Enter');
  assert.equal(await page(`return played`), null);
  await press('Enter');
  assert.deepEqual(await page(`return played`), [0, 1, 3, 1]);
});

test('a finished episode leads to the next one, one that was left early does not', async () => {
  const r = await page(`
    $('[data-lib="1"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    const eps = (await MOCK.detail('s:Breaking Bad')).data.seasons, on = () => $('.c4 .item.on').dataset.ep, got = [];
    const end = async () => { const [s, e] = on().split('.'); await window.onPlaybackEnded(eps[s].eps[e].id); got.push(on()); };
    await end();                                      // left early
    eps[1].eps[4].seen = true; await window.onAppFocus(); got.push(on()); // marked as watched elsewhere: nothing was played
    await end();                                      // finished
    $('[data-ep="0.6"]').click(); await wait(100); await end();   // last one of season 1
    $('[data-ep="1.12"]').click(); await wait(100); eps[1].eps[12].seen = true; await end(); // the very last one
    return got;`);
  assert.deepEqual(r, ['1.4', '1.4', '1.5', '1.0', '1.12']);
});

test('leaving the player shows the library again before the server has answered', async t => {
  // Windows on the CI machines asks for reduced motion, and then there is no page turn
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  t.after(() => send('Emulation.setEmulatedMedia', { features: [] }));
  await desktop();
  const r = await page(`
    const c = document.createElement('canvas'); c.width = c.height = 2;
    const image = c.toDataURL('image/jpeg'), state = MOCK.state;
    MOCK.snapshot = async () => ({ ok: true, data: image });
    MOCK.state = async () => { const r = await state(); Object.assign(r.data, { can_embed: true, embed: true }); return r; };
    MOCK.play = async () => ({ ok: true, data: {} });
    $('[data-lib="0"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    $('[data-play]').click(); await wait(1500);
    const covered = !!$('.flip');
    window.onPlayerClosed(image, false, false); await wait(1500); // onPlaybackEnded has not come yet
    const free = !$('.flip');
    (await MOCK.detail('m:Alien')).data.seen = true; await window.onPlaybackEnded('m:Alien');
    return { covered, free, seen: $('[data-item="0"]').classList.contains('seen') };`);
  assert.deepEqual(r, { covered: true, free: true, seen: true });
});

test('an expired session asks for the password, for the same account', async () => {
  const r = await page(`
    let expired = true, last; const libraries = MOCK.libraries, items = MOCK.items;
    MOCK.items = async id => expired ? { ok: false, code: 'auth', params: {} } : items(id);
    MOCK.login = async (server, user) => { last = [server, user]; expired = false; return { ok: true, data: {} }; };
    $('[data-lib="0"]').click(); $('[data-lib="1"]').click(); await wait(100);
    const dialogs = document.querySelectorAll('.dlg').length, error = !!$('.dlg .err');
    $('.dlg [type=submit]').click(); await wait(100);
    const open = !!$('.dlg'); $('[data-lib="0"]').click(); await wait(100);
    return { dialogs, error, last, open, items: document.querySelectorAll('[data-item]').length };`);
  assert.deepEqual(r, { dialogs: 1, error: true, last: ['http://demo.local:8096', 'demo'], open: false, items: 8 });
});

test('a series opens at the first unwatched episode', async () => {
  const shown = await page(`$('[data-lib="1"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100); return $('.c5 h1').textContent`);
  assert.equal(shown, 'S2E5 · Episode 5'); // season 1 and four episodes of season 2 are watched
});

test('when the tracks of an episode do not load, Play plays the episode that is shown', async () => {
  const r = await page(`
    $('[data-lib="1"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    let played; MOCK.play = async id => { played = id; return { ok: true, data: {} }; };
    MOCK.tracks = async () => ({ ok: false, code: 'unreachable', params: { reason: 'x' } });
    $('[data-ep="0.2"]').click(); await wait(100);
    const on = $('.c4 .item.on').dataset.ep;
    $('[data-play]').click(); await wait(100);
    return { on, played, message: $('.toast').textContent };`);
  assert.deepEqual([r.on, r.played], ['1.4', 'e:Breaking Bad:1:4']);
});

test('picking a track redraws only its column and is what plays', async () => {
  const r = await page(`
    $('[data-lib="0"]').click(); await wait(100); $('[data-item="0"]').click(); await wait(100);
    let audio; MOCK.play = async (id, v, a) => { audio = a; return { ok: true, data: {} }; };
    const row = $('.c2 .item'); $('[data-st="a.1"]').click(); await wait(100);
    const same = row === $('.c2 .item'), on = $('.c5 [data-st="a.1"]').classList.contains('on');
    $('[data-play]').click(); await wait(100);
    return { same, on, audio };`);
  assert.deepEqual(r, { same: true, on: true, audio: 1 });
});

test('server addresses', async () => {
  const cases = { 'nas': 'http://nas:8096', 'nas:9000': 'http://nas:9000', 'https://jf.example.com/jellyfin': 'https://jf.example.com/jellyfin',
    '[fd00::5]': 'http://[fd00::5]:8096', 'http://[fd00::5]:9000/jf': 'http://[fd00::5]:9000/jf' };
  const got = await page(`
    const got = {}; let last; MOCK.login = async s => { last = s; return { ok: true, data: {} }; };
    for (const box of ${JSON.stringify(Object.keys(cases))}) {
      $('[data-act=account]').click(); await wait(80); $('.dlg [type=submit]').click(); await wait(80);
      $('.dlg [name=host]').value = box; $('.dlg [name=port]').value = '8096'; $('.dlg [type=submit]').click(); await wait(80);
      got[box] = last;
    }
    return got;`);
  assert.deepEqual(got, cases);
});

test('remote control: from the library to Play and back', async () => {
  const at = () => page(`return document.activeElement.textContent.trim()`);
  await press('ArrowDown'); // shows the cursor if it is not there yet
  await page(`$('[data-lib="0"]').focus()`);
  await press('Enter');
  assert.match(await at(), /^Alien/);
  await press('ArrowDown', 'Enter');
  assert.equal(await at(), '▶ Play');
  await press('ArrowUp', 'ArrowUp', 'Enter');
  assert.match(await at(), /^English · SDH●$/); // chosen, and the cursor is still on it
  assert.equal(await page(`return window.goBack()`), true);
  assert.match(await at(), /^Blade Runner/);
  await page(`window.goBack()`);
  assert.equal(await at(), 'Movies');
  assert.equal(await page(`return window.goBack()`), false); // nothing left: the app closes
});

test('remote control: resting on a title shows its details, the cursor stays in the list', async () => {
  const view = () => page(`return { at: document.activeElement.textContent.trim().slice(0, 6), shown: $('.c3 h1')?.textContent, on: $('.c2 .item.on')?.dataset.item,
    beside: !!$('.c3') && $('.c3').getBoundingClientRect().right <= innerWidth + 1 && $('.c2').getBoundingClientRect().left >= -1 }`);
  await page(`window.asked = []; const detail = MOCK.detail; MOCK.detail = async id => { asked.push(id); return detail(id); };`);
  await press('ArrowDown');
  await page(`$('[data-lib="0"]').focus()`);
  await press('Enter');
  await wait(600);
  assert.deepEqual(await view(), { at: 'Alien1', shown: 'Alien', on: '0', beside: true }); // the first title, as soon as the library is open
  await page(`window.row = $('[data-item="0"]')`);
  await holdKey('ArrowDown', 4);
  await wait(600);
  assert.deepEqual(await view(), { at: 'Heat19', shown: 'Heat', on: '4', beside: true });
  assert.deepEqual(await page(`return [asked, row.isConnected]`), [['m:Alien', 'm:Heat'], true]); // not those on the way; the list was not rebuilt
  assert.equal(await page(`return $('.c5 [data-st^=s].on')?.dataset.st`), 's.3'); // the server's default subtitle is marked
  await press('Enter');
  assert.equal(await page(`return document.activeElement.textContent.trim()`), '▶ Play');
});

test('remote control: with room for two columns the details are next to the list; a series has its episodes and tracks', async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 860, height: 480, deviceScaleFactor: 1, mobile: false });
  try {
    await press('ArrowDown');
    await page(`$('[data-lib="1"]').focus()`);
    await press('Enter');
    await wait(1200);
    const r = await page(`const x = s => Math.round($(s).getBoundingClientRect().left); return [x('.c2'), x('.c3'), $('.c4 .item.on').dataset.ep, !!$('.c5 [data-st]'), document.activeElement.dataset.item]`);
    assert.deepEqual(r, [0, 430, '1.4', true, '0']);
  } finally { await send('Emulation.clearDeviceMetricsOverride'); }
});

test('Quick Connect: the code is shown until it has been entered', async () => {
  const r = await page(`
    MOCK.quick_poll = async () => ({ ok: true, data: true });
    $('[data-act=account]').click(); await wait(80); $('.dlg [type=submit]').click(); await wait(80); $('.dlg [data-out]').click(); await wait(80);
    const code = $('.dlg .qc').textContent; await wait(3300);
    return { code, open: !!$('.dlg') };`);
  assert.deepEqual(r, { code: '482915', open: false });
});

test('a video that could not be opened says so', async () => {
  assert.match(await page(`window.onPlayerClosed(null, false, true); return $('.toast.show').textContent`), /could not be opened|nicht geöffnet/);
});
