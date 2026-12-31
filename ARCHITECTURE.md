# Unfold – Jellyfin Player – Architecture

Principle: **the player only shows the library. mpv does the playing.** No video code of its own, no transcoding.

## GUI (5 columns)

| # | Content |
|---|---------|
| 1 | Libraries, fullscreen switch, theme menu, text size (− / + in steps of 10, 50–200 %, default 100 %), account / settings at the bottom |
| 2 | Library contents, alphabetical |
| 3 | Poster, title, year, runtime, description |
| 4 | Episodes by season with ✓/○ (series only) |
| 5 | Version (only if the title has several, e.g. 2160p and 1080p), video / audio / subtitle track, ▶ Play at the bottom |

At start only column 1 is shown; column 2 appears after clicking a library, the others after clicking an entry. Widths adapt to the content automatically (capped); dragging sets a fixed width, double-clicking the handle makes it automatic again. The window width follows the visible columns (`win::fit_width`), the height stays as it is. Themes: terminal, nord, blueprint, oled. The last one is made for OLED screens: black without filled areas, little blue, and burn-in protection (`app.js` moves the UI by a pixel every minute and dims it after one to two minutes without input).

Coming back to the app reloads the open list and title, so new episodes show up; the selected episode is kept by its id (`reload()` in `app.js`, also used after playback). The trigger is `visibilitychange` on Android and `WM_ACTIVATEAPP` on Windows (`win::on_activate` → `window.onAppFocus`), where the page is never hidden.

After playback a finished episode (the server says watched) hands over to the next one, also across seasons (`nextEpisode()`).

Keyboard: ←→ switch column, ↑↓ select, a letter jumps within the list (column 2), Enter = play, F11 = fullscreen. The highlight moves at once; while a key is held only the row it stops at is opened (`ahead` in `app.js`). In column 5 ↑↓ move a marker through the tracks, Enter picks the marked one and plays if it is already picked. `/` opens the search (all libraries, movies and series, hits by relevance); Enter/↓ opens the first result, Esc closes. `?` (or "Help" at the bottom of column 1) shows all keys, for the library and during playback.

Letter bar (0-9, A–Z, … if needed) at the top of column 2: a click filters the list to that initial (Ä counts as A), clicking again clears the filter. Groups without entries are dimmed; the bar is hidden while searching.

Animations (motif: book):
- New column: its content opens like a page around the left edge (`.col.unfolding`, several one after another). Choosing another entry unfolds columns 3–5 again; going back folds the removed columns shut (`foldAway()`).
- Opening/leaving mpv (embedded only): the API method `snapshot` returns an image of the page (WebView2's own `CapturePreview`, no screen grab). `pageOut()`/`pageBack()` in `app.js` turn the right half as a leaf around the middle. On the way back, the last video frame lies on the back of the leaf and on the right side at the start: Back/Esc grabs it while mpv still shows it (mpv's `screenshot-raw window`, placed into an image of the whole client area by `win::frame_jpeg`), the frontend decodes it and puts it in place (`window.prepareBack`), the backend waits for that (max 2 s) and only then quits mpv. At the end of a file the frame comes from the last progress report in the final 20 s. Skipped with "reduce motion".

## Tech: Rust + WebView2 (Windows)

```
web/app.js ──► web/webapi.js  (Jellyfin: queries, track lists, addresses, sign-in on Android; shared with Android)
                  └─ window.pywebview.api ──► src/main.rs   App::call (rpc → {ok,data|error}), window, event loop
                                                ├─ src/jellyfin.rs  HTTP with the token (ureq, Windows certificate store), reports
                                                ├─ src/mpv.rs       libmpv, loaded at runtime from lib\libmpv-2.dll
                                                ├─ src/win.rs       Win32: title bar colour, fit_width, player panel, screen grab
                                                └─ src/config.rs    config.json + Windows Credential Manager
```

The split on Windows: the page decides *what* to ask (`http(method, path, body)`) and *what* to play (`mpv(…)`), Rust adds the server address and the token. So the token never reaches the page, the server needs no CORS setting for Windows, and there is one copy of the Jellyfin logic. Accounts (sign-in, switch, sign-out, token storage) and the window stay in Rust.

- Window: `tao` + `wry` (WebView2). `web/` is served from disk through the custom protocol `unfold://` (`http://unfold.localhost/` in WebView2): next to the exe; only debug builds (`cargo run`) also look in the folders above it, the same goes for `lib\libmpv-2.dll` (anyone may create `C:\lib`). WebView2 data (localStorage: theme, text size) lives in `%LOCALAPPDATA%\unfold\WebView2`.
- Bridge: an initialization script defines `window.pywebview.api` (the name is kept from the Python version so `app.js` stays shared with Android). Every method posts `{id, m, a}` over `window.ipc`; Rust runs the call on a worker thread and answers with `window.__unfoldResolve(id, result)`. Calls that need the UI thread (fullscreen, showing/hiding the webview, evaluating JS) go to the event loop as user events. `window.__unfoldWait` lets the backend wait for a promise in the page (used for `prepareBack`).
- `web/mock.js` replaces the backend in a normal browser: open `index.html#mock` (preview without a server).
- Embedded player: `win::embed_*` puts a child window over the web UI: a bar with "← Back" on top (painted with GDI in the theme colours; quits mpv, hidden in fullscreen) and the video area below, whose HWND goes to mpv as `wid`. WebView2 is composited above GDI-painted sibling windows, so the webview is hidden while the panel is up. Esc is bound in mpv (`keybind ESC script-message unfold-back`) and quits as well; `f` = fullscreen of the app window (mpv's `fullscreen` property is observed, reset, and the app window toggled instead; its value at the start, from the option `fullscreen=yes`, only ever enters fullscreen); fallback/setting: own mpv window. mpv creates the embedded window disabled (WS_DISABLED): `win::enable_input()` enables it, otherwise the mouse (OSC) does not work. Keyboard: mpv's window lives in another input queue, so it only gets keys after a click; until then the player panel holds the focus (the hidden page would otherwise keep it) and passes Esc, Enter, arrows, space and characters to mpv as `keypress`.
- Fullscreen (library switch, F11, `f` while playing) toggles the app window; on Windows 11 `win::set_fullscreen_frame` removes the rounded corners and the border. Staying in or leaving fullscreen is carried over into the library; leaving it refits the window width to the columns.
- libmpv: `lib/libmpv-2.dll` (`tools\fetch_libmpv.ps1`, needs 7-Zip) is loaded with `libloading`, no import library needed. The position comes straight from a property observer (`time-pos`); until mpv reports one it is the start position, so a stream that never plays does not erase the resume point. Closing the window while mpv runs quits mpv first and exits after the Stopped report (max 5 s).
- Tokens: Credential Manager under the names Python's `keyring` used (`<user>@<server>@unfold`, or the bare `unfold` entry), so sign-ins from 0.4 carry over.
- Windows only. The Python version (0.1–0.4, which also ran on Linux with its own mpv window) was removed in 0.5.

## Android

```
web/app.js ──► web/webapi.js  (fetch + localStorage)
                  └─ window.Android.play ──► MainActivity.java ──intent──► PlayerActivity (unfold-mpv, in the same APK)
```

- `android/` is a WebView shell; `web/` is bundled as assets directly (no copy). The page runs from `file://`, so the server must allow CORS (Jellyfin's default).
- Touch layout (`html.touch`, set when the backend has no `fit_window`): `#app` scrolls sideways and snaps to columns; one column fills the screen up to 600 px width, two up to 959 px (phone in landscape, tablet in portrait), three up to 1199 px, above that all five fit (`--n` in `base.css`). Play stays at the bottom of column 5 while the tracks scroll. A tap on a library / entry / episode scrolls on to the column it filled, column 3 has a button to the next one where only one fits; the Back button goes one column left (`window.goBack`), then closes the app. No resize handles, no fullscreen switch.
- Remote control (Android TV, Fire TV, also a keyboard on a phone; `html.pad` in `app.js`): the DOM focus is the cursor. Arrows move it (`step()` inside a column, `nextCol()` between them), OK clicks it, on a dropdown it takes the next value; `render()` finds the focused element again by its `data-` attribute. On from the start without a touchscreen, otherwise with the first arrow key; a tap turns it off. When the cursor rests on a title for 0.3 s, its details open beside the list (`peek()`, from 601 px width); only columns 3–5 are redrawn, the list stays. The TV build's manifest has the leanback launcher entry and a banner (`tools/make_icon.py`). In the player, `PlayerActivity.dispatchKeyEvent` handles the D-pad while the controls are hidden, otherwise it moves the Compose focus, which starts on the seek bar.
- Oldest version: Android 7 (API 24, Fire OS 6), set by libmpv, Material 3 and Navigation 3. mpv-android-lib 0.2 and 0.2.1 crashed below Android 9 because `libmpv.so` linked two Vulkan 1.1 functions ([upstream issue](https://github.com/abdallahmehiz/mpv-android/issues/10)); keep it at 0.2.2 or newer. The page needs WebView 88 (`aspect-ratio`, `inset`, `??=`); older ones get a message from `index.html`.
- Player: [unfold-mpv](https://github.com/mogeldev/unfold-mpv), an mpvKt fork kept for Unfold, as the submodule `android/mpvkt`. Its `player/` module is the app as an Android library (same sources); `android/settings.gradle` includes it and takes the plugin and library versions from the fork's version catalog. The merged manifest brings mpvKt's `App`, `PlayerActivity` and settings screen; Unfold's manifest keeps its own name, icon and theme and removes mpvKt's launcher entry and its "open video with" filters.
- Playback: `MainActivity.play()` starts `PlayerActivity` with the mpv-android intent extras (`title`, `position`, `subs` for external text subtitles) plus what the fork adds: `media_id` (the Jellyfin item id; the player's saved state is per item, stream URLs all end in `stream`) and `vid`/`aid`/`sid`, which win over the player's saved state, like the position from the server. The result (`position` in ms) comes back through `window.onPlayerResult` and is sent as the Stopped report; progress reports come from a 10 s timer in `webapi.js` that asks `Android.position()` (MainActivity binds the player's service for that). A position of 0 or -1 is never reported (the server would forget the resume point). In picture-in-picture the library stays usable: playing another title reports the first one as stopped and hands the new one to the running player.
- mpv options live in the player's own settings (decoder, subtitles, mpv.conf …), opened from Unfold's settings dialog; Unfold's mpv options field is hidden on Android.
- Limits: the token is stored in the WebView's app-private localStorage (`allowBackup="false"` keeps it out of cloud backups). Two product flavors, `mobile` and `tv`: the same code, the TV one adds `src/tv` (launcher entry, banner); same `applicationId` and key, so one installs over the other. One APK per ABI (`arm64-v8a`, `armeabi-v7a`, `x86_64`; the last one is not released for TV), ~50–60 MB each with R8; the debug build is unshrunk (~130 MB). Published APKs are signed with a release key kept outside the repo (since 0.5.11): the Gradle property `unfold.keystore` in `~/.gradle/gradle.properties` names a file with `storeFile` (relative to that file), `storePassword`, `keyAlias` and `keyPassword`. Without it the release build uses the debug key of the build machine, and such an APK does not install over a published one. `targetSdk` 34 (35 would need edge-to-edge insets in the WebView). No page-turn animation into the video.
- Browser preview of this backend against a real server: `index.html#web` (Play then shows what would be passed to the player).

## Server communication (after JellyCon)

| Purpose | Call |
|---------|------|
| Header | `Authorization: MediaBrowser Client, Device, DeviceId, Version, Token` |
| Login | `POST /Users/AuthenticateByName {Username, Pw}` → `AccessToken`, `User.Id` |
| Quick Connect | `POST /QuickConnect/Initiate` → `Code`, `Secret`; `GET /QuickConnect/Connect?secret=` every 3 s until `Authenticated`; `POST /Users/AuthenticateWithQuickConnect {Secret}` → as Login. 401 = switched off on the server, 404 = expired (10 min) |
| Libraries | `GET /UserViews?userId=` |
| Contents | `GET /Items?ParentId&Recursive&IncludeItemTypes=Movie,Series,Video&Fields=ProductionYear,SortName&SortBy=SortName` (`Video` = home videos; items with `ExtraType`, i.e. bonus clips, are dropped) |
| Search | `GET /Items?searchTerm&Recursive&IncludeItemTypes=Movie,Series,Video&Limit=100` |
| Details | `GET /Items/{id}?userId=` (incl. `MediaSources[0].MediaStreams`, `UserData`) |
| Episodes | `GET /Shows/{id}/Episodes?userId&IsMissing=false&IsVirtualUnAired=false` (without tracks; the selected episode's tracks come from its Details call, so long series stay fast) |
| Poster | `/Items/{id}/Images/Primary?maxHeight&tag` (only if `ImageTags.Primary`) |
| Start | `POST /Items/{id}/PlaybackInfo` → `PlaySessionId` |
| Stream | `/Videos/{id}/stream?static=true&MediaSourceId&PlaySessionId&DeviceId` (no token: posters, streams and subtitles need none, and addresses end up in logs) |
| Report | `POST /Sessions/Playing`, `/Playing/Progress` (every ~10 s, also while paused: the server drops a player it does not hear from for 5 min), `/Playing/Stopped` with `PositionTicks`, `RunTimeTicks`, `PlaySessionId`, `IsPaused`; one after the other, nothing after Stopped |

Versions: a title with several files has several `MediaSources`; `st.vers` (names) and `st.ver` (index) come with the tracks, `tracks(id, ver)` loads the tracks of another version and `play(…, colors, ver)` streams that `MediaSourceId` (also for its external subtitles). The Android `webapi.js` does the same.

"Watched" is set by the server from the Stopped report; afterwards the frontend reloads (`onPlaybackEnded`). On Windows the library is shown before that, as soon as mpv has closed (`onPlayerClosed`): a server that does not answer must not hold it up. Resume: `UserData.PlaybackPositionTicks` → `mpv --start`.

## Accounts
- Several accounts: `accounts` in the config (server, user, user_id, own `device_id`, token in the Windows Credential Manager per `user@server`), `active` = the active account. "Account" dialog: click an account to switch, "Add account", "Sign out" (removes the active account). Every account has its own device_id so sign-ins on the same server do not sign each other out. User names are matched case-insensitively (like Jellyfin). Single-account configs from before 0.2 are converted once on start.
- Quick Connect: `quick_start` / `quick_poll` in `src/main.rs` and `webapi.js` keep the secret, the page only gets the code. The server ties the sign-in to the device_id of the first request, so it always uses a new one, also for an account that is already there.
- Expired session: a 401 opens the sign-in dialog with server and user filled in (`signInAgain()` in `app.js`).
- The password is never stored, only the token (Credential Manager, otherwise the config file).
- The config is written to a temp file and swapped in (no half-written file after a crash); a file that cannot be parsed is kept as `config.json.bad`, one that cannot be read is never written over.
- Playback: one player at a time (a second Play while mpv runs or starts is ignored). The start report goes to the server only once mpv is running.

## Known limitations
- Windows: the exe is unsigned. Defender's ML heuristics have flagged a build as a trojan (0.5.0); 0.5.1 avoids the calls that look like spyware (screen grab, `AttachThreadInput`). A code-signing certificate (Azure Trusted Signing, SignPath) would be the lasting fix; false positives can be reported at microsoft.com/wdsi/filesubmission.
- Subtitles: embedded ones first, then external text subtitles (srt/ass/vtt, loaded by mpv from the server via `/Videos/{id}/{source}/Subtitles/{index}/Stream.{fmt}`; mpv numbers them afterwards). External image subtitles (e.g. `.sup`) and external audio files are not offered. Preselected is the subtitle the server picks for the user (`DefaultSubtitleStreamIndex`, from their Jellyfin settings), else “Off”.
- Settings: free mpv options, e.g. `hwdec=auto fullscreen=yes`.
- mpv track number = position per type in Jellyfin's order.

## Tools
- `tools\build.ps1`: release build into `dist\Unfold`; `tools\make_installer.ps1`: that plus the Inno Setup installer and the portable zip in `installer\out`; `tools\fetch_libmpv.ps1`: downloads `lib\libmpv-2.dll` (GPL-3.0: the build puts `licenses\` next to it; update `licenses\libmpv.txt` with the release tag); `tools\make_icon.py` (Python + Pillow, rarely needed): regenerates `assets\icon.*`.
- `tools/check_native.py` (also in CI): do the APKs' native libraries load on the oldest Android version we promise?
- Browser preview of `web/`: `python -m http.server 8123 --directory web`, then `http://localhost:8123/#mock`.

## Run
```
.\tools\fetch_libmpv.ps1   # once, needs 7-Zip
cargo run                  # JF_DEBUG=1 for dev tools
cargo test                              # Rust unit tests
node --test "tests/*.test.mjs"          # web/webapi.js against a fake server and player, web/app.js in headless Edge
```
The version number lives in `Cargo.toml`; the Android build, the installer and the exe take it from there (`versionCode` in `android/app/build.gradle` is counted up by hand).
Requirements: Rust (rustup, MSVC toolchain), Visual Studio Build Tools with the Windows SDK, the WebView2 runtime (part of Windows 10/11).

## Languages (i18n)
- All texts live in `web/locales/<code>.js` (`en` is the reference); `web/i18n.js` provides `I18N.t(key, {vars})` with placeholders `{name}`, plurals via `key_one`/`key_other` (`t('seasons', {n})`) and a fallback to English.
- New language: create `locales/xx.js` following `en.js` (incl. `_name`) and include it in `web/index.html`. It shows up automatically in the login dialog and in the settings.
- Start: saved language (`lang` in the config), otherwise the system language, otherwise English. Switch in the login dialog or under settings.
- The backend translates nothing: errors are `AppError::Code(code, params)` and arrive as `err_<code>` in the frontend. The label of the back button is supplied by the frontend when playing.
- The last subtitle entry is always "Off" (text `subs_off`); titles and descriptions come untranslated from the server.
- Everything else in the repository (code, comments, docs, scripts) is English; only the app content is multilingual.
