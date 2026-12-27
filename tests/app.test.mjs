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

test('Quick Connect: the code is shown until it has been entered', async () => {
  const r = await page(`
    MOCK.quick_poll = async () => ({ ok: true, data: true });
    $('[data-act=account]').click(); await wait(80); $('.dlg [type=submit]').click(); await wait(80); $('.dlg [data-out]').click(); await wait(80);
    const code = $('.dlg .qc').textContent; await wait(3300);
    return { code, open: !!$('.dlg') };`);
  assert.deepEqual(r, { code: '482915', open: false });
});

test('a video that could not be opened says so', async () => {
  assert.match(await page(`await window.onPlaybackEnded(null, false, true); return $('.toast.show').textContent`), /could not be opened|nicht geöffnet/);
});
