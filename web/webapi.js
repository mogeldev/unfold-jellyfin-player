// The Jellyfin backend for Windows and Android: what the library shows and what the player gets. Answers as
// {ok, data|error}, like web/mock.js.
// Windows: src/main.rs sends the HTTP requests (it adds server address and token, so the page never has the token),
// starts mpv and sends the playback reports. Accounts and the window are handled there too.
// Android: fetch and localStorage (the server must allow CORS, which is Jellyfin's default); the player is the
// mpvkt-rolling fork built into the app, started through window.Android (android/app/src/main/java/…/MainActivity.java).
// Browser preview against a real server: index.html#web (Play then only shows what the player would get).
(() => {
  const native = window.pywebview?.api; // the Windows shell
  if (!native && !window.Android && location.hash !== '#web') return;
  const VERSION = window.Android?.version?.() || '0'; // from Cargo.toml, via the Android build
  const MS = 1e4; // Jellyfin ticks per millisecond
  class AppError extends Error { constructor(code, params = {}) { super(code); this.code = code; this.params = params; } }
  // An answer of the Windows shell
  const unwrap = r => { if (r.ok) return r.data; throw r.code ? new AppError(r.code, r.params) : new Error(r.error); };

  // Accounts outside Windows, as in src/config.rs; the token lives in the WebView's app-private storage
  let cfg = { accounts: [], active: 0 };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem('cfg')) }; } catch (_) {}
  const save = () => localStorage.setItem('cfg', JSON.stringify(cfg));
  const acc = () => cfg.accounts[cfg.active];
  // The signed-in account: server, user_id, device_id (and the token, outside Windows)
  async function session() {
    const a = native ? unwrap(await native.state()) : acc();
    if (!a || (native && !a.logged_in)) throw new AppError('not_logged_in');
    return a;
  }

  async function req(a, method, path, params, body) {
    if (params) path += '?' + new URLSearchParams(params);
    if (native) return unwrap(await native.http(method, path, body ?? null));
    let r, raw;
    try {
      r = await fetch(a.server + path, {
        method, body: body && JSON.stringify(body), signal: AbortSignal.timeout?.(15000), // shortcut: WebView before 103 has no timeout, drop the ?. when those TVs are gone
        headers: {
          Authorization: `MediaBrowser Client="Unfold", Device="Android", DeviceId="${a.device_id}", Version="${VERSION}"` + (a.token ? `, Token="${a.token}"` : ''),
          'Content-Type': 'application/json', Accept: 'application/json' } });
      raw = await r.text(); // the time limit covers the body too
    } catch (e) { throw new AppError('unreachable', { reason: e.message }); }
    if (r.status === 401) throw new AppError('auth');
    if (!r.ok) throw new AppError('server_error', { code: r.status });
    return raw ? JSON.parse(raw) : null;
  }
  // Sign-in outside Windows. The same account (server + user, case-insensitive) is only updated
  const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  const find = (server, user) => cfg.accounts.findIndex(a => a.server === server && a.user.toLowerCase() === user.toLowerCase());
  function addAccount(a, user, r) {
    if (!r?.AccessToken || !r.User?.Id) throw new AppError('auth');
    let i = find(a.server, user);
    if (i < 0) i = cfg.accounts.length;
    cfg.accounts[i] = { ...a, user, token: r.AccessToken, user_id: r.User.Id };
    cfg.active = i; save();
  }
  let quick = null; // Quick Connect under way: { a, secret }
  // What its addresses answer: 401 = switched off, 404 = the code has expired (after 10 minutes)
  const quickReq = (...x) => req(...x).catch(e => {
    throw e.code === 'auth' ? new AppError('quick_off') : e.code === 'server_error' && e.params.code === 404 ? new AppError('quick_expired') : e;
  });
  const item = (a, id) => req(a, 'GET', `/Items/${encodeURIComponent(id)}`, { userId: a.user_id });

  // Jellyfin descriptions often contain HTML (<br>, <i> …): plain text with line breaks
  const text = s => new DOMParser().parseFromString((s || '').replace(/<br\s*\/?>/gi, '\n'), 'text/html').body.textContent.trim();
  const minutes = d => Math.round((d.RunTimeTicks || 0) / MS / 60000);
  const seen = d => !!d.UserData?.Played;
  // 'Video' = home videos. SortName is what the server sorts by ("The Matrix" under M).
  const LIST = { Recursive: 'true', IncludeItemTypes: 'Movie,Series,Video', Fields: 'ProductionYear,SortName', EnableImages: 'false' };
  const summary = i => ({ id: i.Id, name: i.Name, sort: i.SortName, year: i.ProductionYear ?? '', type: i.Type === 'Series' ? 'series' : 'movie', seen: seen(i) });
  async function list(params) {
    const a = await session(), r = await req(a, 'GET', '/Items', { userId: a.user_id, ...LIST, ...params });
    return r.Items.filter(i => !i.ExtraType).map(summary); // bonus clips are videos too: the search would list them
  }
  const SUB = { srt: 'srt', subrip: 'srt', ass: 'ass', ssa: 'ass', vtt: 'vtt', webvtt: 'vtt' }; // external text subtitles: codec → format of the stream URL
  const subFmt = s => SUB[(s.Codec || '').toLowerCase()];
  // Track names per type (embedded ones first, mpv counts them in this order; then the external text subtitles that mpv
  // loads afterwards; 'Off' last), the external subtitle streams and the MediaSourceId. External audio is not offered:
  // nothing loads it. sd: the subtitle the server picked for this user (their Jellyfin settings), else 'Off'.
  function streams(d, ver = 0) {
    const srcs = d.MediaSources?.length ? d.MediaSources : [{}], n = Math.min(+ver || 0, srcs.length - 1), src = srcs[n];
    const all = src.MediaStreams || d.MediaStreams || [];
    const name = s => s.DisplayTitle || s.Title || s.Language || '?';
    const of = (type, f = () => true) => all.filter(s => s.Type === type && f(s));
    const ext = of('Subtitle', s => s.IsExternal && subFmt(s));
    const subs = [...of('Subtitle', s => !s.IsExternal), ...ext];
    const def = src.DefaultSubtitleStreamIndex >= 0 ? subs.findIndex(s => s.Index === src.DefaultSubtitleStreamIndex) : -1;
    return { ext, msId: src.Id || d.Id, st: { v: of('Video').map(name), a: of('Audio', s => !s.IsExternal).map(name),
      s: subs.map(name).concat('Off'), sd: def < 0 ? subs.length : def, ver: n,
      ...(srcs.length > 1 ? { vers: srcs.map((x, i) => x.Name || `Version ${i + 1}`) } : {}) } };
  }

  let starting = false;  // a second Play while one is being prepared (double tap) is ignored
  let endSession = null; // Android: ends the running player session (progress timer, Stopped report)

  async function start(id, v, a, sub, colors, ver) {
    const acct = await session(), d = await item(acct, id), { st, ext, msId } = streams(d, ver), key = encodeURIComponent(id);
    const psid = (await req(acct, 'POST', `/Items/${key}/PlaybackInfo`, { UserId: acct.user_id }, { UserId: acct.user_id })).PlaySessionId;
    // Paths on the server. No token in them: Jellyfin serves streams, subtitles and posters without one
    const path = `/Videos/${key}/stream?` + new URLSearchParams({ static: 'true', MediaSourceId: msId, PlaySessionId: psid, DeviceId: acct.device_id });
    const subs = ext.map(s => `/Videos/${key}/${encodeURIComponent(msId)}/Subtitles/${s.Index}/Stream.${subFmt(s)}`);
    const resume = Math.round((d.UserData?.PlaybackPositionTicks || 0) / MS), runtime = d.RunTimeTicks;
    const title = d.Type === 'Episode' ? `${d.SeriesName || ''} S${d.ParentIndexNumber || 0}E${d.IndexNumber || 0} ${d.Name}` : d.Name;
    // mpv counts per track type from 1, in the same order as Jellyfin
    const tracks = { ...(st.v.length ? { vid: String(v + 1) } : {}), ...(st.a.length ? { aid: String(a + 1) } : {}),
      ...(st.s.length > 1 ? { sid: (sub ?? st.sd) === st.s.length - 1 ? 'no' : String((sub ?? st.sd) + 1) } : {}) };
    // The playback report; the position is added when it is sent
    const info = { ItemId: id, MediaSourceId: msId, PlaySessionId: psid, PlayMethod: 'DirectStream', CanSeek: true, // IsPaused is added when it is sent
      ...(runtime ? { RunTimeTicks: runtime } : {}) };
    if (native) { // the shell starts mpv, reports the position and calls window.onPlayerClosed and onPlaybackEnded
      unwrap(await native.mpv({ path, subs, title, ...tracks, start: resume / 1000, report: info }, colors));
      return {};
    }
    const p = { url: acct.server + path, title, id, position: resume, ...tracks, subs: subs.map(s => acct.server + s) };
    if (!window.Android) return { cmd: JSON.stringify({ ...p, url: undefined, subs: p.subs.length }) }; // browser preview
    // kind: '' (start), '/Progress' or '/Stopped'; reporting must never disturb playback
    // One after the other: a progress report arriving after '/Stopped' would show the title as still playing
    let sent = Promise.resolve();
    const report = (kind, ms, paused = false) => sent = sent.then(() =>
      req(acct, 'POST', '/Sessions/Playing' + kind, null, { ...info, IsPaused: paused, PositionTicks: Math.round(ms * MS) }).catch(() => {}));
    // Picture-in-picture keeps the library usable: end the running title first, the player then takes the new one
    await endSession?.(window.Android.position());
    window.Android.play(JSON.stringify(p));
    report('', resume);
    // The last position the player gave. 0 and -1 are never reported: the server would forget the resume point
    let last = resume;
    const timer = setInterval(() => { const ms = window.Android.position(); if (ms > 0) report('/Progress', last = ms, window.Android.paused()); }, 10000);
    endSession = pos => { endSession = null; clearInterval(timer); return report('/Stopped', pos > 0 ? pos : last); };
    // Called by MainActivity when the player closes, with the last position in ms (-1 or 0: the player has none).
    // "Watched" is decided by the server from the position.
    window.onPlayerResult = async pos => {
      await endSession?.(pos);
      window.onPlaybackEnded?.(id);
    };
    return {};
  }

  const api = {
    state: () => ({ logged_in: !!acc(), server: acc()?.server || '', user: acc()?.user || '', can_embed: false,
      lang: cfg.lang || '', active: cfg.active, accounts: cfg.accounts.map(a => `${a.user} @ ${a.server}`) }),
    set_lang(lang) { cfg.lang = String(lang).slice(0, 16); save(); },
    save_settings() {}, // player options live in the player's own settings (player_settings)
    player_settings() { window.Android?.playerSettings(); },
    async login(server, user, password) {
      server = server.trim().replace(/\/+$/, '');
      const a = { server, device_id: cfg.accounts[find(server, user)]?.device_id || newId() };
      addAccount(a, user, await req(a, 'POST', '/Users/AuthenticateByName', null, { Username: user, Pw: password }));
    },
    // Quick Connect: quick_start gives the code to show, quick_poll signs in once it has been entered elsewhere (true)
    async quick_start(server) {
      const a = { server: server.trim().replace(/\/+$/, ''), device_id: newId() };
      const r = await quickReq(a, 'POST', '/QuickConnect/Initiate');
      if (!r?.Secret || !r.Code) throw new AppError('quick_off');
      quick = { a, secret: r.Secret };
      return r.Code;
    },
    async quick_poll() {
      if (!quick) throw new AppError('quick_expired');
      const { a, secret } = quick;
      if (!(await quickReq(a, 'GET', '/QuickConnect/Connect', { secret }))?.Authenticated) return false;
      const r = await req(a, 'POST', '/Users/AuthenticateWithQuickConnect', null, { Secret: secret });
      addAccount(a, r?.User?.Name || '', r);
      quick = null;
      return true;
    },
    switch_account(i) { cfg.active = +i; save(); },
    async logout() {
      const a = acc();
      if (a) { await req(a, 'POST', '/Sessions/Logout').catch(() => {}); cfg.accounts.splice(cfg.active, 1); }
      cfg.active = 0; save();
    },
    async libraries() {
      const a = await session();
      return (await req(a, 'GET', '/UserViews', { userId: a.user_id })).Items
        .filter(v => !v.CollectionType || ['movies', 'tvshows', 'homevideos'].includes(v.CollectionType))
        .map(v => ({ id: v.Id, name: v.Name }));
    },
    items: id => list({ ParentId: id, SortBy: 'SortName', SortOrder: 'Ascending' }),
    search: term => (term = (term || '').trim()) ? list({ searchTerm: term, Limit: 100 }) : [], // all libraries, by relevance
    async detail(id) {
      const a = await session(), d = await item(a, id), tag = d.ImageTags?.Primary;
      const base = { id: d.Id, name: d.Name, year: d.ProductionYear ?? '', ov: text(d.Overview), seen: seen(d), min: minutes(d),
        poster: tag ? `${a.server}/Items/${d.Id}/Images/Primary?maxHeight=500&tag=${tag}` : null };
      if (d.Type !== 'Series') return { ...base, type: 'movie', st: streams(d).st };
      const eps = (await req(a, 'GET', `/Shows/${encodeURIComponent(id)}/Episodes`, { userId: a.user_id, IsMissing: 'false', IsVirtualUnAired: 'false' })).Items;
      const seasons = new Map();
      for (const e of eps) {
        const n = e.ParentIndexNumber || 0;
        if (!seasons.has(n)) seasons.set(n, []);
        seasons.get(n).push({ id: e.Id, n: e.IndexNumber || 0, t: e.Name, min: minutes(e), seen: seen(e) });
      }
      return { ...base, type: 'series', seasons: [...seasons].sort((x, y) => x[0] - y[0]).map(([n, eps]) => ({ n, eps: eps.sort((x, y) => x.n - y.n) })) };
    },
    tracks: async (id, ver) => streams(await item(await session(), id), ver).st,
    async play(...args) {
      if (starting) return {};
      starting = true;
      try { return await start(...args); } finally { starting = false; }
    },
  };
  window.WEBAPI = Object.fromEntries(Object.entries(api).map(([k, f]) => [k, async (...a) => {
    try { return { ok: true, data: await f(...a) }; }
    catch (e) { return e instanceof AppError ? { ok: false, code: e.code, params: e.params } : { ok: false, error: e.name === 'Error' ? e.message : `${e.name}: ${e.message}` }; }
  }]));
  if (native) { // accounts, settings and the window belong to the shell
    delete window.WEBAPI.player_settings;
    for (const k of ['state', 'set_lang', 'save_settings', 'login', 'quick_start', 'quick_poll', 'switch_account', 'logout', 'set_chrome', 'toggle_fullscreen', 'snapshot', 'fit_window'])
      window.WEBAPI[k] = native[k];
  }
})();
