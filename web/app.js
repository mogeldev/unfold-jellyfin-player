// Frontend: 5 columns. Data comes from web/webapi.js (Windows and Android) or web/mock.js (browser preview).
(async () => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hue = s => [...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;

  // The browser preview without a server opens index.html#mock
  const raw = location.hash === '#mock' ? window.MOCK : window.WEBAPI;
  if (!raw) return;
  const t = (k, v) => I18N.t(k, v);
  // Touch: the window cannot follow the columns (Android), so #app scrolls sideways instead (base.css: html.touch)
  const touch = !raw.fit_window;
  document.documentElement.classList.toggle('touch', touch);
  let go = 0; // touch: column to scroll to after the next render (the one the last tap filled)
  // Android with a remote (or a keyboard): DOM focus is the cursor (html.pad). On from the start where there is no
  // touchscreen (TV), otherwise with the first arrow key; a tap turns it off
  let pad = false;
  const setPad = on => { pad = on; document.documentElement.classList.toggle('pad', on); };
  setPad(touch && !matchMedia('(any-pointer: coarse)').matches);
  const APP = 'Unfold – Jellyfin Player';
  // Backend errors arrive as a code (+ params) and are translated here
  const fail = r => Object.assign(new Error(r.code ? t('err_' + r.code, r.params) : r.error), { code: r.code });
  const call = async (n, ...a) => {
    const r = await raw[n](...a);
    if (!r.ok) throw fail(r);
    return r.data;
  };

  const app = document.getElementById('app');
  const toast = document.createElement('div');
  toast.className = 'toast';
  document.body.append(toast);
  const say = (msg, ms = 4000) => {
    toast.textContent = msg; toast.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => toast.classList.remove('show'), ms);
  };
  const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { if (e.code === 'auth') signInAgain(e.message); else say(t('error', { msg: e.message }), 7000); } };

  // ---- Theme ----
  const THEMES = ['terminal', 'nord', 'blueprint', 'oled'];
  let theme = THEMES[0];
  try { theme = localStorage.getItem('theme') || theme; } catch (_) {}
  if (!THEMES.includes(theme)) theme = THEMES[0];
  document.documentElement.dataset.theme = theme;

  // Burn-in protection, used by the oled theme (themes.css): every minute the UI moves by a pixel (3 × 3 positions),
  // after one to two minutes without input it dims
  let minutes = 0, idle = 0;
  const wake = () => { idle = 0; document.documentElement.classList.remove('idle'); };
  ['pointermove', 'pointerdown', 'wheel', 'keydown', 'visibilitychange'].forEach(e => addEventListener(e, wake, { capture: true, passive: true }));
  setInterval(() => {
    const root = document.documentElement;
    minutes++;
    root.style.setProperty('--ox', minutes % 3 + 'px');
    root.style.setProperty('--oy', Math.floor(minutes / 3) % 3 + 'px');
    root.classList.toggle('idle', ++idle >= 2);
  }, 60000);

  // Text size in %, 50–200 in steps of 10; acts via --sc on font, spacing and column caps (CAP)
  let fsOn = false; // fullscreen switch (library); the window itself cannot be queried
  let scale = 100;
  try { scale = +localStorage.getItem('scale') || scale; } catch (_) {}
  scale = Math.min(200, Math.max(50, Math.round(scale / 10) * 10));
  function setScale(p) {
    scale = Math.min(200, Math.max(50, p));
    document.documentElement.style.setProperty('--sc', scale / 100);
    try { localStorage.setItem('scale', scale); } catch (_) {}
  }
  setScale(scale);

  // ---- Dialog (login, account, settings) ----
  // Window frame (title bar) in the theme colour so the window blends into the UI
  const chrome = () => { if (raw.set_chrome) raw.set_chrome(getComputedStyle(document.body).backgroundColor); };
  function setTheme(n) {
    theme = n; document.documentElement.dataset.theme = n;
    try { localStorage.setItem('theme', n); } catch (_) {}
    chrome();
  }
  chrome();
  const fieldHtml = f => `<label${f.flex ? ` style="flex:${f.flex}"` : ''}>${esc(f.label)}` + (f.type === 'select'
    ? `<select name="${f.k}">${f.options.map(o => `<option${o === f.value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`
    : `<input name="${f.k}" type="${f.type || 'text'}" value="${esc(f.value || '')}" autocomplete="off">`) + `</label>`;
  // Fields with the same `row` sit side by side
  const fieldsHtml = fields => {
    let out = '', i = 0;
    while (i < fields.length) {
      const r = fields[i].row;
      if (!r) { out += fieldHtml(fields[i++]); continue; }
      let g = '';
      while (i < fields.length && fields[i].row === r) g += fieldHtml(fields[i++]);
      out += `<div class="inline">${g}</div>`;
    }
    return out;
  };
  // langs: language choice in the dialog; a click closes it with { __lang }, the caller rebuilds it
  // keys: [[heading, [[key, text], …]], …] (help); such a dialog also closes with Esc
  // code: shown large (Quick Connect); until: the dialog also closes when this promise settles; submit null: no such button
  function form(title, fields, { submit = t('ok'), cancel = null, note = '', error = '', themes = false, langs = false, accounts = null, out = '', keys = null, code = '', until = null } = {}) {
    return new Promise(res => {
      const d = document.createElement('div'), before = document.activeElement;
      d.className = 'dlg';
      d.innerHTML = `<form><div class="h">${esc(title)}</div>${note ? `<div class="meta">${esc(note)}</div>` : ''}
        ${code ? `<div class="qc">${esc(code)}</div>` : ''}
        ${fieldsHtml(fields)}
        ${accounts ? `<div class="accs">${accounts.list.map((n, i) => `<a class="item${i === accounts.on ? ' on' : ''}" data-acc="${i}">${esc(n)}</a>`).join('')}</div>` : ''}
        ${keys ? keys.map(([h, rows]) => `<div class="kh">${esc(h)}</div>` + rows.map(([k, s]) => `<div class="kr"><kbd>${esc(k)}</kbd><span>${esc(s)}</span></div>`).join('')).join('') : ''}
        ${error ? `<div class="err">${esc(error)}</div>` : ''}
        <div class="row">${submit ? `<button class="play" type="submit">${esc(submit)}</button>` : ''}${out ? `<button class="play alt" type="button" data-out>${esc(out)}</button>` : ''}${cancel ? `<button class="play alt" type="button" data-x>${esc(cancel)}</button>` : ''}</div>
        ${themes ? `<div class="themes">${THEMES.map(n => `<a class="item${n === theme ? ' on' : ''}" data-th="${n}">${n}</a>`).join('')}</div>` : ''}
        ${langs ? `<div class="themes">${I18N.languages().map(l => `<a class="item${l.code === I18N.lang ? ' on' : ''}" data-lang="${l.code}">${esc(l.name)}</a>`).join('')}</div>` : ''}</form>`;
      document.body.append(d);
      const f = d.querySelector('form');
      (f.querySelector('input') || f.querySelector('button')).focus();
      d.querySelectorAll('[data-th]').forEach(a => a.addEventListener('click', () => {
        setTheme(a.dataset.th);
        d.querySelectorAll('[data-th]').forEach(b => b.classList.toggle('on', b === a));
      }));
      const done = v => { if (!d.isConnected) return; d.remove(); if (pad && app.contains(before)) hold(before); res(v); };
      d.querySelectorAll('[data-lang]').forEach(a => a.addEventListener('click', () =>
        done({ ...Object.fromEntries(new FormData(f)), __lang: a.dataset.lang })));
      f.addEventListener('submit', e => { e.preventDefault(); done(Object.fromEntries(new FormData(f))); });
      d.querySelectorAll('[data-acc]').forEach(a => a.addEventListener('click', () => done({ __acc: +a.dataset.acc })));
      d.querySelector('[data-out]')?.addEventListener('click', () => done({ ...Object.fromEntries(new FormData(f)), __out: true }));
      d.querySelector('[data-x]')?.addEventListener('click', () => done(null));
      until?.then(() => done(null), () => done(null));
      if (keys) d.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); done(null); } });
    });
  }
  // Help: keyboard control in the library and during playback (mpv default keys + our own)
  const help = () => form(t('help'), [], { submit: t('close'), keys: [
    [t('help_library'), [['← →', t('k_cols')], ['↑ ↓', t('k_sel')], ['A–Z', t('k_letter')], ['Enter', t('k_play')],
      ['/', t('k_search')], ['Esc', t('k_search_close')], ['F11', t('k_fs')], ['?', t('k_help')]]],
    [t('help_playback'), [['Esc', t('k_back')], [t('k_space'), t('k_pause')], ['← →', t('k_seek')], ['↑ ↓', t('k_seek_long')],
      ['j', t('k_subs')], ['#', t('k_audio')], ['f', t('k_fs')]]]] });
  // Switch language and remember it in the backend
  async function setLang(code) {
    I18N.set(code);
    try { await call('set_lang', I18N.lang); } catch (_) {}
  }
  // Quick Connect: show the code until it has been entered on a device that is signed in. false = cancelled
  async function quickConnect(server) {
    const code = await call('quick_start', server);
    let open = true, asking = false; // asking stays true once there is a result
    const poll = (async () => {
      for (;;) {
        await new Promise(r => setTimeout(r, 3000));
        if (!open) return false;
        asking = true;
        const r = await raw.quick_poll();
        if (r.ok && r.data) return true;
        if (!r.ok && r.code !== 'unreachable') throw fail(r); // a network that drops out for a moment does not end it
        if (!open) return false;
        asking = false;
      }
    })();
    await form(t('quick'), [], { note: t('quick_note'), code, submit: null, cancel: t('cancel'), until: poll });
    open = false;
    return asking ? poll : false; // cancelled while a question was under way: it may have signed in
  }
  // The server no longer takes the token (expired, or revoked there). One dialog, however many requests failed
  let signing = false;
  async function signInAgain(error) {
    if (signing || document.querySelector('.dlg')) { say(t('error', { msg: error }), 7000); return; }
    signing = true;
    try { if (await login(await call('state'), true, error)) await home(); }
    catch (e) { say(t('error', { msg: e.message }), 7000); }
    finally { signing = false; }
  }
  // canCancel (add account, expired session): cancelling returns false
  async function login(st = {}, canCancel = false, error = '') {
    let p = { proto: 'http', host: '', port: '8096', user: st.user || '' };
    try {
      const u = new URL(st.server);
      p = { ...p, proto: u.protocol.slice(0, -1), host: u.hostname + u.pathname.replace(/\/$/, ''), port: u.port };
    } catch (_) {}
    for (;;) {
      const v = await form(APP, [
        { k: 'proto', label: t('protocol'), type: 'select', options: ['http', 'https'], value: p.proto, row: 'srv', flex: 1 },
        { k: 'host', label: t('server'), value: p.host, row: 'srv', flex: 3 },
        { k: 'port', label: t('port'), value: p.port, row: 'srv', flex: 1 },
        { k: 'user', label: t('user'), value: p.user },
        { k: 'password', label: t('password'), type: 'password' }], { submit: t('sign_in'), cancel: canCancel ? t('cancel') : null, out: t('quick'), error, themes: true, langs: true });
      if (!v) return false;
      p = { proto: v.proto, host: v.host, port: v.port, user: v.user };
      if (v.__lang) { await setLang(v.__lang); error = ''; continue; } // rebuild the dialog in the new language, keeping the input
      // A full address in the server box wins over the protocol box: a pasted https:// must never be sent as http
      const box = v.host.trim(), typed = /^https?(?=:\/\/)/i.exec(box)?.[0].toLowerCase();
      const [, host, own, path] = box.replace(/^https?:\/\//i, '').match(/^(\[[^\]]*\]|[^\/:]*)(:\d+)?[^\/]*(.*)$/); // [..]: IPv6; path: server behind a base URL (host/jellyfin)
      const port = own || (typed === 'https' || !v.port.trim() ? '' : ':' + v.port.trim()); // the port box starts with 8096, an http port
      if (!host) { error = t('err_no_server'); continue; }
      const server = `${typed || v.proto}://${host}${port}${path}`;
      try {
        if (!v.__out) { await call('login', server, v.user, v.password); return true; }
        if (await quickConnect(server)) return true;
        error = '';
      } catch (e) { error = e.message; }
    }
  }

  // ---- State ----
  let fcol = 'c1', keynav = false; // focused column for the keyboard
  let ahead = null, rest; // row the arrow keys have reached but that is not open yet: { attr, v, nav }; timer that opens it
  let track = ''; // column 5: row of the keyboard cursor ('a.1'), '' = none
  let showEp = false; // scroll column 4 to the selected episode with the next render
  // Search: runs across all libraries, results appear in column 2 instead of the library list
  let searchOn = false, query = '', searching = false, focusSearch = false, searchToken = 0, searchTimer;
  let letter = null; // active letter filter ('0-9', 'A'…'Z', '…') in the library list
  let libs = [], lib = -1, items = [], it = null, si = 0, ei = 0, sel = { ver: 0, v: 0, a: 0, s: null };
  let nav = 0; // counts what the user opens: an answer for something older is dropped
  const target = () => it.type === 'movie' ? it : it.seasons[si].eps[ei];
  const resetSel = () => { sel = { ver: 0, v: 0, a: 0, s: null }; }; // s: filled in with the tracks
  const unplayable = d => d.type === 'series' && !d.seasons.length;
  function pick() {
    si = 0; ei = 0; resetSel();
    if (it.type !== 'series') return;
    // the first unwatched episode; specials (season 0) only when nothing else is left
    const order = [...it.seasons.keys()].sort((a, b) => !it.seasons[a].n - !it.seasons[b].n);
    si = order[0];
    for (const s of order) {
      const e = it.seasons[s].eps.findIndex(x => !x.seen);
      if (e >= 0) { si = s; ei = e; return; }
    }
  }
  // Episodes come without tracks (long series stay fast): load them for the selected episode; also for another version of the title
  const ensureTracks = async () => {
    const c = target(), ver = sel.ver, st = c.st?.ver === ver ? c.st : await call('tracks', c.id, ver);
    if (c !== target() || ver !== sel.ver) return; // something else was chosen meanwhile
    c.st = st;
    sel.s ??= st.sd; // no subtitle chosen yet: the server's default for this user
  };
  // Another episode or version. If its tracks do not load, the old choice stays: the page still shows it, so Play must play it
  async function choose(change) {
    const old = [si, ei, sel], tok = nav;
    change();
    const now = sel;
    try { await ensureTracks(); } catch (e) {
      if (tok === nav && sel === now) { [si, ei, sel] = old; render(); }
      throw e;
    }
  }
  const selectItem = guard(async i => {
    const tok = ++nav, d = await call('detail', items[i].id);
    if (tok !== nav) return;
    if (unplayable(d)) return say(t('no_results'));
    it = d; pick(); await ensureTracks(); render();
  });
  // Remote control: the cursor rests on a title. Shows it beside the list; the cursor stays where it is
  let peekTimer;
  const peek = guard(async row => {
    const here = () => document.activeElement === row;
    if (!here()) return;
    const tok = ++nav, d = await call('detail', items[row.dataset.item].id);
    if (tok !== nav || !here()) return; // moved on, or OK was pressed
    if (unplayable(d)) return say(t('no_results'));
    it = d; pick(); renderDetail(); // the text does not wait for the tracks
    await ensureTracks();
    if (tok === nav) renderTracks();
  });
  app.addEventListener('focusin', e => {
    clearTimeout(peekTimer);
    const i = e.target.dataset.item;
    if (!pad || i === undefined || items[i].id === it?.id || !matchMedia('(min-width:601px)').matches) return; // narrower: one column fills the screen
    peekTimer = setTimeout(peek, 300, e.target);
  });
  const selectLib = guard(async i => {
    const tok = ++nav;
    searchToken++; searching = false; // a search still under way must not replace the library list
    const list = await call('items', libs[i].id);
    if (tok !== nav) return;
    searchOn = false; query = ''; letter = null; lib = i; items = list; it = null;
    render();
  });

  // Another account or a new sign-in: back to the list of libraries
  async function home() {
    nav++; lib = -1; items = []; it = null; searchOn = false; query = '';
    libs = await guard(call)('libraries') || []; render(); // unreachable server: still draw, "Account" must stay usable
  }

  // ---- Search ----
  const listItems = () => searchOn ? (query.trim() ? call('search', query.trim()) : []) : call('items', libs[lib].id);
  const refreshList = () => { const l = app.querySelector('.c2 .lst'); if (l) l.innerHTML = listHtml(); };
  const runSearch = guard(async () => {
    const tok = ++searchToken;
    if (!query.trim()) { items = []; searching = false; refreshList(); return; }
    searching = true;
    try {
      const res = await call('search', query.trim());
      if (tok !== searchToken) return; // typed again in the meantime
      items = res;
    } finally { if (tok === searchToken) { searching = false; refreshList(); } }
  });
  function openSearch() {
    nav++; searchOn = true; query = ''; lib = -1; items = []; it = null; focusSearch = true; fcol = 'c2';
    render();
  }
  function closeSearch() {
    nav++; searchOn = false; query = ''; items = []; it = null; searchToken++; fcol = 'c1';
    render();
  }
  app.addEventListener('input', e => {
    if (!e.target.classList.contains('q')) return;
    query = e.target.value;
    clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250);
  });
  app.addEventListener('keydown', e => {
    if (!e.target.classList.contains('q')) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if ((e.key === 'Enter' || e.key === 'ArrowDown') && items.length) { // open the first result, keyboard moves into the list
      e.preventDefault(); clearTimeout(searchTimer); e.target.blur(); fcol = 'c2'; keynav = true; selectItem(0);
    }
  });

  // Like an open book: one image of the UI; the left half stays, the right half
  // turns as a leaf around the middle to the left (front = image, back = paper). Back = animation in reverse.
  let flip = null;
  // The turn has ended. The limit: without drawn frames an animation never finishes, and the cover must not stay
  const turned = f => Promise.race([f.anims[0].finished, new Promise(r => setTimeout(r, 2000))]);
  async function pageOut() {
    if (reduceMotion || flip) return;
    const snap = raw.snapshot && (await raw.snapshot()).data;
    if (!snap) return;
    const img = new Image(); img.src = snap; await img.decode();
    const paper = getComputedStyle(document.body).backgroundColor;
    const bg = `background-image:url(${snap});background-size:200% 100%`;
    const el = document.createElement('div');
    el.className = 'flip';
    el.innerHTML = `<div class="fl" style="${bg};background-position:0 0"></div>
      <div class="fr"><div class="cast"></div></div>
      <div class="leaf"><div class="front" style="${bg};background-position:100% 0"><div class="shade"></div></div>
      <div class="back" style="background-color:${paper}"><div class="shade"></div></div></div>`;
    document.body.append(el);
    const leaf = el.querySelector('.leaf'), cast = el.querySelector('.cast'), shade = el.querySelector('.front .shade');
    const o = { duration: 1100, easing: 'cubic-bezier(.45,.05,.25,1)', fill: 'forwards' };
    flip = {
      el, anims: [
        leaf.animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(-180deg)' }], o),
        cast.animate([{ opacity: 0 }, { opacity: 1, offset: .4 }, { opacity: 0 }], o),
        shade.animate([{ opacity: 0 }, { opacity: 1 }], o)]
    };
    await turned(flip);
  }
  // frame: last video frame from mpv; it covers the leaf back and the right side so the transition begins seamlessly.
  // Back/Esc: the backend calls this before mpv quits and waits until the frame is decoded and in place.
  window.prepareBack = async frame => {
    if (!flip || flip.framed || !frame) return;
    try {
      const img = new Image(); img.src = frame; await img.decode();
      const set = (sel, pos) => Object.assign(flip.el.querySelector(sel).style,
        { backgroundImage: `url(${frame})`, backgroundSize: '200% 100%', backgroundPosition: pos });
      set('.fr', '100% 0'); set('.back', '0 0');
      flip.framed = true;
    } catch { /* broken image: paper colour instead of video, the cover must go away anyway */ }
  };
  async function pageBack(frame) {
    if (!flip) return;
    await window.prepareBack(frame); // end of file: the frame only arrives now
    const f = flip; flip = null;
    f.anims.forEach(a => a.reverse());
    await turned(f);
    f.el.remove();
  }

  // Load what is open again and keep the selection. wait: something to finish before the new data is drawn
  let reloads = 0; // only the newest reload counts: an older answer may lack the watched state
  let ended = ''; // id of what has ended and not been looked at by reload() yet
  // Watched to the end: on to the next episode. After the last special nothing follows
  function nextEpisode() {
    const s = it.seasons[si], n = s.eps[ei + 1] ? [si, ei + 1] : s.n && it.seasons[si + 1] ? [si + 1, 0] : null;
    if (!n) return;
    [si, ei] = n; resetSel(); showEp = true;
  }
  async function reload(wait) {
    if (!it && lib < 0) return wait;
    const tok = nav, n = ++reloads;
    const [d, list] = await Promise.all([it && call('detail', it.id), listItems(), wait]);
    // something else was opened in the meantime, or a column is being dragged
    if (n !== reloads) return;
    const done = ended;
    ended = '';
    if (tok !== nav || document.body.classList.contains('dragging')) return;
    items = list;
    focusSearch = !!document.activeElement?.matches('.q'); // the search field is rebuilt: keep the cursor in it
    if (!d || unplayable(d)) it = null;
    else {
      const old = target();
      it = d;
      if (d.type === 'series') { // by id: new episodes and seasons move the positions
        const s = d.seasons.findIndex(x => x.eps.some(e => e.id === old.id));
        if (s < 0) pick();
        else { si = s; ei = d.seasons[s].eps.findIndex(e => e.id === old.id); target().st = old.st; }
        if (target().id === done && target().seen) nextEpisode();
      }
    }
    try { if (it) await ensureTracks(); } finally { render(); } // without the tracks too: Play plays what is shown
  }
  // The app stays open for days: coming back to it loads what is new on the server
  if (touch) document.addEventListener('visibilitychange', guard(async () => { if (!document.hidden) await reload(); }));
  // Windows: called by src/main.rs, the page itself is never hidden, not even minimized. The delay lets the click that
  // brought the window to the front land first; while the page turn of a video is up, nothing is loaded: onPlaybackEnded does it.
  window.onAppFocus = guard(async () => {
    wake();
    if (!document.querySelector('.flip')) await reload(new Promise(r => setTimeout(r, 300)));
  });

  // Windows, as soon as mpv has closed: back to the library, without waiting for the server
  // failed: mpv could not open the video
  let turning = null; // the page turn back
  window.onPlayerClosed = (frame, fs, failed) => {
    wake(); // no input reached the page during the video
    if (failed) say(t('play_failed'), 7000);
    fsOn = !!fs; // fullscreen may have been toggled in the video: update the switch
    app.querySelector('[data-fs]')?.classList.toggle('swon', fsOn);
    turning = pageBack(frame);
  };
  // Once the server has the last position (or did not answer): reload the watched state. id: what was played, null if it failed
  window.onPlaybackEnded = guard(async id => {
    ended = id;
    await reload(turning);
  });

  // ---- Render ----
  // List in column 2: library alphabetical with letter dividers, search results in server order (relevance)
  // Initial group of a title: A–Z (accents ignored, Ä → A), digits → '0-9', everything else (e.g. kana) → '…'
  const bucket = name => {
    const c = (name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase();
    return /[A-Z]/.test(c) ? c : /[0-9]/.test(c) ? '0-9' : '…';
  };
  const AZ = ['0-9', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  // The name the server sorts by ("The Matrix" → "matrix"), so that the letters fit the order of the list
  const sortName = x => x.sort || x.name;
  // Filter bar 0-9, A–Z: groups without entries are dimmed, “…” appears only when needed
  function azHtml() {
    const have = new Set(items.map(x => bucket(sortName(x))));
    return `<div class="az">${(have.has('…') ? [...AZ, '…'] : AZ).map(k =>
      `<a class="az-k${have.has(k) ? '' : ' off'}${k === letter ? ' on' : ''}" data-az="${k}">${k}</a>`).join('')}</div>`;
  }
  const shownCount = () => letter ? items.filter(x => bucket(sortName(x)) === letter).length : items.length;
  function listHtml() {
    if (searchOn && query.trim() && !items.length && !searching) return `<div class="letter">${esc(t('no_results'))}</div>`;
    let last = '';
    return (searchOn || !items.length ? '' : azHtml()) + items.map((x, i) => {
      const L = bucket(sortName(x));
      if (letter && L !== letter) return '';
      const hd = !searchOn && !letter && L !== last ? (last = L, `<div class="letter">${esc(L)}</div>`) : '';
      return hd + `<a class="item${it && x.id === it.id ? ' on' : ''}${x.seen ? ' seen' : ''}" data-item="${i}"><span>${esc(x.name)}</span><span class="mark">${x.type === 'series' ? t('series') : esc(x.year)}</span></a>`;
    }).join('');
  }
  const section = ([n, c]) => `<section class="col c${n}">${c}</section>`;
  function render() {
    held = pad ? keyOf(document.activeElement) : ''; // the rebuild drops the focus
    const keep = Object.fromEntries([...app.querySelectorAll('.col')].map(c => [c.classList[1], c.scrollTop]));
    const c1 = `<div class="h">${t('libraries')}</div>` +
      libs.map((l, i) => `<a class="item${i === lib ? ' on' : ''}" data-lib="${i}">${esc(l.name)}</a>`).join('') +
      `<a class="item${searchOn ? ' on' : ''}" data-act="search"><span>${t('search')}</span><span class="mark">/</span></a>` +
      `<div class="foot"><a class="item sw${fsOn ? ' swon' : ''}" data-fs title="F11"><span>${t('fullscreen')}</span><i class="tg"></i></a>
      <div class="item row"><span>${t('theme')}</span><span class="dd"><select class="sel" data-theme-sel>${THEMES.map(n => `<option${n === theme ? ' selected' : ''}>${n}</option>`).join('')}</select></span></div>
      <div class="item row"><span>${t('scale')}</span><span class="stp"><a class="${scale <= 50 ? 'off' : ''}" data-sc="-10">−</a><span>${scale}%</span><a class="${scale >= 200 ? 'off' : ''}" data-sc="10">+</a></span></div>
      <a class="item" data-act="account">${t('account')}</a><a class="item" data-act="settings">${t('settings')}</a>
      <a class="item" data-act="help"><span>${t('help')}</span><span class="mark">?</span></a></div>`;
    const c2 = (searchOn
      ? `<div class="h sh"><input class="q" size="14" placeholder="${esc(t('search_placeholder'))}" value="${esc(query)}" spellcheck="false" autocomplete="off"></div>`
      : `<div class="h">${esc(libs[lib]?.name)} · ${letter ? shownCount() + '/' : ''}${items.length}</div>`) + `<div class="lst">${listHtml()}</div>`;
    const old = [...app.querySelectorAll('.col')].map(c => [c, c.getBoundingClientRect(), c.scrollTop]);
    const before = new Set(old.map(([c]) => colNo(c)));
    // Columns that are added unfold (not on the very first build); columns that go away fold shut
    const commit = parts => {
      app.innerHTML = parts.map(section).join('');
      const fresh = it && it.id !== shownId; // another entry selected: columns 3–5 unfold again
      shownId = it?.id;
      finish(keep, before.size ? parts.map(p => p[0]).filter(n => !before.has(n) || (fresh && n >= 3)) : []);
      foldAway(old.filter(([c]) => !parts.some(p => p[0] === colNo(c))));
    };
    // Columns appear step by step: only 1 at first, 2 after a library click, all after an entry click
    if (!it) { commit(lib < 0 && !searchOn ? [[1, c1]] : [[1, c1], [2, c2]]); return; }
    commit([[1, c1], [2, c2], ...detailCols()]);
  }
  // Columns 3 to 5: details, episodes (series only), tracks
  function detailCols() {
    const c3 = `<div class="d"><div class="poster" style="--hue:${hue(it.name)};${it.poster ? `background-image:url('${esc(it.poster)}')` : ''}"></div><h1>${esc(it.name)}</h1>
      <div class="meta">${esc(it.year)} · ${it.type === 'movie' ? esc(it.min) + ' ' + t('min') : t('seasons', { n: it.seasons.length })}${it.seen ? ' · ' + t('watched') : ''}</div>${!touch ? '' : it.type === 'series' ? `<button class="play next" data-go="4">${t('episodes')}</button>` : `<button class="play next" data-go="5">${t('audio')} · ${t('subtitles')}</button>`}<p>${esc(it.ov)}</p></div>`; // touch: the way on from this column
    const c4 = it.type !== 'series' ? '' : `<div class="h">${t('episodes')}</div>` + it.seasons.map((s, a) =>
      `<div class="letter">${esc(t('season', { n: s.n }))}</div>` + s.eps.map((e, b) =>
        `<a class="item${a === si && b === ei ? ' on' : ''}${e.seen ? ' seen' : ''}" data-ep="${a}.${b}"><span>${e.seen ? '✓' : '○'} ${esc(e.n)}. ${esc(e.t)}</span><span class="meta">${esc(e.min)} ${t('min')}</span></a>`).join('')).join('');
    return [[3, c3], ...(it.type === 'series' ? [[4, c4]] : []), [5, tracksHtml()]];
  }
  // Another title without a new list: render() would rebuild that too, slow for a big library on a TV
  function renderDetail() {
    const old = app.querySelectorAll('.c3,.c4,.c5'), parts = detailCols();
    old.forEach(c => c.remove());
    app.insertAdjacentHTML('beforeend', parts.map(section).join(''));
    shownId = it.id;
    markRow('item', items.findIndex(x => x.id === it.id));
    layout(old.length ? [] : parts.map(p => p[0])); // the page turn only when the columns are new, not for every title
    showEpisode();
    hold(document.activeElement);
  }

  // Column 5: tracks and Play
  function tracksHtml() {
    const cur = target();
    const title = it.type === 'movie' ? it.name : `S${it.seasons[si].n}E${cur.n} · ${cur.t}`;
    // 'subs_off': the last subtitle entry is always “Off”, the text comes from the language file
    const list = (k, label) => `<div class="h">${label}</div>` + (k === 'ver' ? cur.st.vers : cur.st?.[k] || []).map((n, i, arr) =>
      `<a class="item${sel[k] === i ? ' on' : ''}${track === `${k}.${i}` ? ' at' : ''}" data-st="${k}.${i}"><span>${esc(k === 's' && i === arr.length - 1 ? t('subs_off') : n)}</span><span class="mark">${sel[k] === i ? '●' : ''}</span></a>`).join('');
    return `<div class="d"><h1>${esc(title)}</h1><div class="meta">${it.type === 'series' ? esc(it.name) + ' · ' : ''}${esc(cur.min)} ${t('min')}</div></div>` +
      (cur.st?.vers ? list('ver', t('version')) : '') + list('v', t('video')) + list('a', t('audio')) + list('s', t('subtitles')) +
      `<div class="foot"><button class="play" data-play>${t('play')}</button><div class="note">${t('play_note')}</div></div>`;
  }
  // Another track: only column 5 changes. render() would rebuild the whole list, slow for a big library on a TV
  function renderTracks() {
    const c = app.querySelector('.c5'), top = c.scrollTop;
    held = pad ? keyOf(document.activeElement) : '';
    c.innerHTML = tracksHtml();
    c.scrollTop = top;
    go = 0;
    markFocus();
    if (held) hold(app.querySelector(held));
  }

  // Back: the old columns (always the trailing ones) stay as a copy on top of the window and fold shut from right to left
  let shownId = null;
  function foldAway(gone) {
    if (reduceMotion) return;
    gone.forEach(([c, r, top], k) => {
      Object.assign(c.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      c.style.setProperty('--i', gone.length - 1 - k);
      c.classList.add('folding');
      document.body.append(c); // outside #app so render()/layout() do not count them
      c.scrollTop = top;
      setTimeout(() => c.remove(), 1000);
    });
  }

  const markFocus = () => app.querySelectorAll('.col').forEach(c => c.classList.toggle('focus', c.classList.contains(fcol)));
  function showEpisode() {
    const c4 = app.querySelector('.c4');
    if (c4) c4.scrollTop = c4.querySelector('.item.on').offsetTop - c4.clientHeight / 2;
  }
  function finish(keep, added) {
    layout(added);
    app.querySelectorAll('.col').forEach(c => c.scrollTop = keep[c.classList[1]] || 0);
    if (showEp || (touch && added.includes(4))) showEpisode(); // on to the next episode, or a series was opened: show it, not season 1
    showEp = false;
    if (!app.querySelector('.col.' + fcol)) fcol = 'c1';
    if (pad) holdAfterRender();
    else if (touch && go) app.scrollTo({ left: app.querySelector('.c' + go)?.offsetLeft, behavior: 'smooth' });
    go = 0;
    const fc = app.querySelector('.col.' + fcol);
    fc.classList.add('focus');
    if (focusSearch) { // re-activate the search field after the rebuild (cursor at the end)
      const q = app.querySelector('.q');
      if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
      focusSearch = false;
    }
    if (ahead) markRow(ahead.attr, ahead.v);
    if (keynav) { fc.querySelector('.item.on')?.scrollIntoView({ block: 'nearest' }); keynav = false; }
  }

  // ---- Remote control (pad): arrows move the focus, OK (Enter) presses what has it ----
  let held = ''; // selector of the focused element, to find it again after a render
  const PAD = '.item:not(.row),.az-k:not(.off),.stp a:not(.off),select,input,button';
  const keyOf = e => {
    if (!app.contains(e)) return '';
    const a = [...e.attributes].find(x => x.name.startsWith('data-'));
    return a ? `[${a.name}="${a.value}"]` : e.matches('.q') ? '.q' : '';
  };
  const padEls = box => {
    const els = [...box.querySelectorAll(PAD)].filter(e => e.offsetParent); // without the hidden ones
    return els.length || box.scrollHeight <= box.clientHeight + 4 ? els : [box]; // column 3: nothing to press, but a long text to scroll
  };
  // Where a column is entered: Play, the selected entry, the first entry
  const entry = box => {
    const els = box ? padEls(box) : [];
    return els.find(e => e.matches('[data-play]')) || els.find(e => e.matches('.item.on')) || els.find(e => e.matches('.item')) || els[0];
  };
  function hold(e) {
    if (!e) return;
    if (!e.matches('input,select,button')) e.tabIndex = -1;
    e.focus({ preventScroll: true });
    const c = e.closest('.col');
    if (!c) { e.scrollIntoView({ block: 'nearest' }); return; }
    const l = c.offsetLeft, edge = x => x.offsetLeft + x.offsetWidth - app.clientWidth;
    const c3 = c.matches('.c2') && app.querySelector('.c3'), r = c3 && edge(c3) <= l ? edge(c3) : edge(c); // the list: with the details beside it
    if (l < app.scrollLeft || r > app.scrollLeft) app.scrollTo({ left: l < app.scrollLeft ? l : r, behavior: 'smooth' });
    if (e === c || c.classList.contains('unfolding')) return; // the page turn distorts the positions
    const a = e.getBoundingClientRect(), b = c.getBoundingClientRect(), m = 90; // keeps the neighbours in view and clears the Play foot
    if (a.top < b.top + m) c.scrollTop += a.top - b.top - m;
    else if (a.bottom > b.bottom - m) c.scrollTop += a.bottom - b.bottom + m;
  }
  function holdAfterRender() {
    if (document.querySelector('.dlg')) return;
    const to = go === 3 ? (it?.type === 'series' ? 4 : 5) : go; // what was opened: on to the next choice
    hold((to && entry(app.querySelector('.c' + to))) || (held && app.querySelector(held)) || entry(app.querySelector('.' + fcol)));
  }
  // Letter bar, stepper, theme chips and button rows: left and right inside, up and down from line to line
  const groupOf = e => e.closest('.az,.stp,.themes,.inline,.row');
  function step(els, e, key) {
    const d = /Right|Down/.test(key) ? 1 : -1, r = e.getBoundingClientRect(), g = groupOf(e);
    const mates = g ? els.filter(x => x !== e && groupOf(x) === g).map(x => [x, x.getBoundingClientRect()]) : [];
    const nearest = (list, far) => list.sort((a, b) => far(a[1]) - far(b[1]))[0]?.[0];
    if (/Left|Right/.test(key)) return nearest(mates.filter(([, b]) => Math.abs(b.top - r.top) < 20 && d * (b.left - r.left) > 0), b => Math.abs(b.left - r.left));
    const line = nearest(mates.filter(([, b]) => d * (b.top - r.top) >= 20), b => Math.abs(b.top - r.top) * 1000 + Math.abs(b.left - r.left));
    if (line) return line;
    let i = els.indexOf(e) + d;
    while (g && els[i] && groupOf(els[i]) === g) i += d;
    const n = els[i], ng = n && groupOf(n), all = ng ? els.filter(x => groupOf(x) === ng) : [];
    return all.find(x => x.matches('.on')) || all[0] || n;
  }
  const nextCol = (c, d) => { // the next column in this direction that has something to hold
    const cols = [...app.querySelectorAll('.col')];
    for (let i = cols.indexOf(c) + d; cols[i]; i += d) if (entry(cols[i])) return cols[i];
  };
  let okAt = 0; // when OK went down last, 0 = released
  if (touch) {
    addEventListener('pointerdown', () => setPad(false), true);
    addEventListener('keyup', e => { if (e.key === 'Enter') okAt = 0; }, true);
    addEventListener('keydown', e => {
      if (!/^(Arrow(Up|Down|Left|Right)|Enter)$/.test(e.key) || (e.isComposing && e.key === 'Enter') || e.ctrlKey || e.altKey || e.metaKey) return;
      const dlg = document.querySelector('.dlg'), at = document.activeElement, field = at.matches('input');
      e.stopPropagation(); // not for the desktop keyboard control below
      setPad(true);
      const col = dlg || at.closest('.col');
      if (!col || !col.contains(at)) { e.preventDefault(); hold(dlg ? padEls(dlg)[0] : entry(app.querySelector('.' + fcol))); return; } // the first press shows the cursor
      if (e.key === 'Enter') {
        // Held: must not press what gets the focus next. WebView leaves e.repeat false for the OK key; the time limit is for
        // a keyup that went to the player
        const again = okAt && e.timeStamp - okAt < 700;
        okAt = e.timeStamp;
        if (again) { e.preventDefault(); return; }
        if (at.matches('.q') && items.length) { e.preventDefault(); hold(entry(col)); } // typed: on to the results
        else if (at.matches('select')) { // the next value: the system's own list is hard to use with a remote
          e.preventDefault(); at.selectedIndex = (at.selectedIndex + 1) % at.length;
          at.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (!at.matches('button,input')) { e.preventDefault(); at.click(); }
        return;
      }
      const side = /Left|Right/.test(e.key), right = e.key === 'ArrowRight';
      if (field && side && at.selectionStart !== (right ? at.value.length : 0)) return; // the text cursor moves first
      e.preventDefault();
      if (at === col && !side) { col.scrollBy(0, e.key === 'ArrowDown' ? 120 : -120); return; }
      hold(step(padEls(col), at, e.key) || (side && !dlg && entry(nextCol(col, right ? 1 : -1))));
    }, true);
  }

  // ---- Keyboard: ←→ column, ↑↓ selection, a letter jumps in the list, Enter = play (column 5: first picks the marked track) ----
  // The highlight moves at once; a held key opens only the row it stops at. Opening every row on the way would drop each
  // answer for the next question, and nothing would move
  function markRow(attr, v) {
    app.querySelectorAll(`.item.on[data-${attr}]`).forEach(x => x.classList.remove('on'));
    const x = app.querySelector(`.item[data-${attr}="${v}"]`);
    x?.classList.add('on');
    return x;
  }
  // Highlight back on what is really open
  function dropAhead() {
    clearTimeout(rest);
    if (!ahead) return;
    const { attr } = ahead;
    ahead = null;
    markRow(attr, { lib, item: it ? items.findIndex(x => x.id === it.id) : -1, ep: `${si}.${ei}` }[attr]);
  }
  async function openAhead() {
    const a = ahead, x = a.nav === nav && app.querySelector(`.item[data-${a.attr}="${a.v}"]`), f = fcol;
    if (x) {
      const opened = onClick({ target: x });
      fcol = f; // ←→ may have moved on already
      await opened;
    }
    if (ahead === a) dropAhead();
  }
  function setTrack(v) {
    track = v;
    app.querySelectorAll('.c5 [data-st]').forEach(x => x.classList.toggle('at', x.dataset.st === v));
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'F11') { e.preventDefault(); app.querySelector('[data-fs]')?.click(); return; }
    if (document.querySelector('.dlg') || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.ctrlKey || e.altKey || e.metaKey) return;
    const cols = ['c1', 'c2', 'c4', 'c5'].filter(c => app.querySelector('.col.' + c));
    const attr = { c1: 'lib', c2: 'item', c4: 'ep' }[fcol];
    const k = e.key;
    if (k === '/') { e.preventDefault(); openSearch(); return; }
    if (k === '?') { e.preventDefault(); help(); return; }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      e.preventDefault();
      fcol = cols[Math.max(0, Math.min(cols.length - 1, cols.indexOf(fcol) + (k === 'ArrowRight' ? 1 : -1)))];
      markFocus(); setTrack(''); // nothing else changes
      return;
    }
    if (k === 'Enter') {
      e.preventDefault();
      if (ahead || e.repeat) return; // column 5 does not show the highlighted title yet
      const x = track && app.querySelector(`.c5 [data-st="${track}"]`);
      if (x && !x.classList.contains('on')) onClick({ target: x });
      else app.querySelector('[data-play]')?.click();
      return;
    }
    if (fcol === 'c5' && (k === 'ArrowDown' || k === 'ArrowUp')) {
      e.preventDefault();
      const rows = [...app.querySelectorAll('.c5 [data-st]')], i = rows.findIndex(x => x.dataset.st === track) + (k === 'ArrowDown' ? 1 : -1);
      const x = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (x) { setTrack(x.dataset.st); x.scrollIntoView({ block: 'nearest' }); }
      return;
    }
    if (!attr) return;
    const els = [...app.querySelectorAll(`.col.${fcol} [data-${attr}]`)];
    let i = els.findIndex(x => x.classList.contains('on'));
    if (k === 'ArrowDown') i = Math.min(els.length - 1, i + 1);
    else if (k === 'ArrowUp') i = Math.max(0, i - 1);
    else if (fcol === 'c2' && k.length === 1 && /\p{L}/u.test(k)) {
      i = els.findIndex(x => sortName(items[x.dataset.item]).toUpperCase().startsWith(k.toUpperCase())); // among the rows shown
      if (i < 0) return;
    } else return;
    e.preventDefault();
    if (!els[i]) return;
    clearTimeout(rest);
    ahead = { attr, v: els[i].dataset[attr], nav };
    markRow(attr, ahead.v).scrollIntoView({ block: 'nearest' });
    if (e.repeat) rest = setTimeout(openAhead, 150); else openAhead();
  });

  // ---- Column widths: automatic to fit the content (fit-content, capped).
  // Dragging sets a fixed width for that column, double-click on the handle = automatic again. ----
  const CAP = { 1: 220, 2: 340, 3: 380, 4: 340, 5: 400 }; // fixed caps in px: the window adapts to the columns, not the other way round
  let M = {};
  try { M = JSON.parse(localStorage.getItem('manualWidths')) || {}; } catch (_) {}
  const saveM = () => { try { localStorage.setItem('manualWidths', JSON.stringify(M)); } catch (_) {} };
  const colNo = c => +c.className.match(/\bc(\d)\b/)[1];
  function template() {
    app.style.gridTemplateColumns = [...app.querySelectorAll('.col')]
      .map(c => { const n = colNo(c); return M[n] ? M[n] + 'px' : `fit-content(${Math.round(CAP[n] * scale / 100)}px)`; }).join(' ') + ' 1fr';
  }
  function place() {
    app.querySelectorAll('.rz').forEach(h => {
      const c = app.querySelector('.c' + h.dataset.rz);
      h.style.left = (c.offsetLeft + c.offsetWidth - 3) + 'px';
    });
  }
  const handles = () => {
    app.querySelectorAll('.rz').forEach(h => h.remove());
    app.insertAdjacentHTML('beforeend', [...app.querySelectorAll('.col')].map(c => `<div class="rz" data-rz="${colNo(c)}"></div>`).join(''));
    place();
  };
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let unfoldToken = 0;
  // Window width = sum of the visible columns (at least MINW); only send when it changes
  const MINW = 420;
  let lastFit = MINW; // the start window is already MINW wide
  const fit = sum => {
    const want = Math.max(Math.round(sum), MINW);
    if (!raw.fit_window || want === lastFit) return;
    lastFit = want;
    raw.fit_window(Math.round(want * devicePixelRatio));
  };
  function layout(added = []) {
    const token = ++unfoldToken;
    app.style.transition = '';
    app.querySelectorAll('.rz').forEach(h => h.remove());
    template();
    const cols = [...app.querySelectorAll('.col')];
    const fin = cols.map(c => c.offsetWidth); // target widths (forces layout)
    fit(fin.reduce((a, b) => a + b, 0));
    if (!added.length || reduceMotion) { handles(); return; }
    // Page turn: the column has its width at once, its content opens like a book page around the left edge
    cols.filter(c => added.includes(colNo(c))).forEach((c, k) => { c.style.setProperty('--i', k); c.classList.add('unfolding'); });
    handles();
    setTimeout(() => {
      if (token !== unfoldToken) return; // rendered again in the meantime
      cols.forEach(c => { c.classList.remove('unfolding'); c.style.removeProperty('--i'); });
    }, 1000);
  }
  // Android back button: close a dialog, else one column to the left; false = nothing left to go back to (the app closes)
  window.goBack = () => {
    const x = document.querySelector('.dlg [data-x]');
    if (x) { x.click(); return true; }
    if (pad) {
      let to = document.activeElement.closest('.col');
      do to = to && nextCol(to, -1); while (to && entry(to) === to); // not the column that is only text
      hold(entry(to));
      return !!to;
    }
    const prev = [...app.querySelectorAll('.col')].reverse().find(c => c.offsetLeft < app.scrollLeft - 1);
    if (prev) app.scrollTo({ left: prev.offsetLeft, behavior: 'smooth' });
    return !!prev;
  };
  window.refit = () => { lastFit = 0; layout(); }; // after fullscreen: fit the window width to the columns again
  app.addEventListener('pointerdown', e => {
    const h = e.target.closest('[data-rz]');
    if (!h) return;
    const n = +h.dataset.rz, x0 = e.clientX, w0 = app.querySelector('.c' + n).offsetWidth;
    h.setPointerCapture(e.pointerId);
    h.classList.add('drag'); document.body.classList.add('dragging');
    const move = m => { M[n] = Math.max(90, Math.min(900, w0 + m.clientX - x0)); template(); place(); };
    const up = () => {
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up);
      h.classList.remove('drag'); document.body.classList.remove('dragging'); saveM();
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
  });
  app.addEventListener('dblclick', e => {
    const h = e.target.closest('[data-rz]');
    if (h) { delete M[+h.dataset.rz]; template(); place(); saveM(); }
  });

  // ---- Clicks ----
  app.addEventListener('click', e => { clearTimeout(peekTimer); dropAhead(); setTrack(''); onClick(e); });
  const onClick = guard(async e => { // also called by the keyboard, with { target }
    const q = a => e.target.closest(`[data-${a}]`);
    let x;
    go = q('lib') || e.target.closest('[data-act=search]') ? 2 : q('item') ? 3 : q('ep') ? 5 : 0;
    const col = e.target.closest('.col');
    if (col) { const c = [...col.classList].find(n => /^c\d$/.test(n)); fcol = c === 'c3' ? 'c2' : c; }
    if ((x = q('az'))) {
      if (x.classList.contains('off')) return;
      letter = letter === x.dataset.az ? null : x.dataset.az; // clicking again clears the filter
      render(); app.querySelector('.c2').scrollTop = 0;
      return;
    } else if ((x = q('fs'))) { // no render(): the switch should flip with a transition
      if (raw.toggle_fullscreen) await call('toggle_fullscreen');
      fsOn = !fsOn; x.classList.toggle('swon', fsOn);
      return;
    }
    else if ((x = q('go'))) { app.scrollTo({ left: app.querySelector('.c' + x.dataset.go).offsetLeft, behavior: 'smooth' }); return; }
    else if ((x = q('sc'))) setScale(scale + +x.dataset.sc);
    else if ((x = q('lib'))) return selectLib(+x.dataset.lib);
    else if ((x = q('item'))) return selectItem(+x.dataset.item);
    else if ((x = q('ep'))) await choose(() => { [si, ei] = x.dataset.ep.split('.').map(Number); resetSel(); });
    else if ((x = q('st'))) {
      const [k, i] = x.dataset.st.split('.');
      if (k !== 'ver') { sel[k] = +i; renderTracks(); return; }
      await choose(() => { resetSel(); sel.ver = +i; }); // another version has its own tracks
    }
    else if ((x = q('act'))) {
      if (x.dataset.act === 'search') { openSearch(); return; }
      if (x.dataset.act === 'help') { help(); return; }
      const st = await call('state');
      if (x.dataset.act === 'account') {
        const v = await form(t('account'), [], { submit: t('add_account'), cancel: t('close'), out: t('sign_out'),
          accounts: { list: st.accounts, on: st.active } });
        if (!v) return;
        if (v.__acc !== undefined) { if (v.__acc === st.active) return; await call('switch_account', v.__acc); }
        else if (v.__out) await call('logout');
        else if (!(await login({ server: st.server }, true))) return;
        if (!(await call('state')).logged_in) await login();
        await home();
        return;
      } else {
        const EMB = t('play_embedded'), EXT = t('play_external');
        const langs = I18N.languages();
        const v = await form(t('settings'), [
          { k: 'lang', label: t('language'), type: 'select', options: langs.map(l => l.name), value: langs.find(l => l.code === I18N.lang)?.name },
          ...(st.can_embed ? [{ k: 'embed', label: t('playback'), type: 'select', options: [EMB, EXT], value: st.embed ? EMB : EXT }] : []),
          ...(st.mpv_opts === undefined ? [] : [{ k: 'mpv_opts', label: t('mpv_opts'), value: st.mpv_opts }])],
          { submit: t('save'), cancel: t('cancel'), out: raw.player_settings ? t('player_settings') : '' }); // Android: the player has its own settings
        if (v?.__out) { call('player_settings'); return; }
        if (v) {
          await call('save_settings', { mpv_opts: (v.mpv_opts || '').trim(), embed: v.embed !== EXT });
          const code = langs.find(l => l.name === v.lang)?.code;
          if (code && code !== I18N.lang) { await setLang(code); render(); }
          say(t('saved'));
        }
      }
      return;
    } else if (q('play')) {
      const cs = getComputedStyle(document.body);
      const s = await call('state');
      const flip = s.can_embed && s.embed; // embedded: the UI turns like a book page, the video appears behind it
      if (flip) await pageOut();
      let r;
      try { r = await call('play', target().id, sel.v, sel.a, sel.s, { bg: cs.backgroundColor, fg: cs.color, back: t('back') }, sel.ver); }
      catch (err) { await pageBack(); throw err; }
      say(r.cmd || t('mpv_started'));
      return;
    } else return;
    render();
  });

  app.addEventListener('change', e => {
    if (e.target.matches('[data-theme-sel]')) { setTheme(e.target.value); render(); }
  });

  // ---- Start ----
  await guard(async () => {
    const st = await call('state');
    I18N.set(st.lang || I18N.detect()); // saved language, otherwise the system language
    if (!st.logged_in) await login(st);
    await home();
  })();
})();
