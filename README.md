# Unfold – Jellyfin Player

[![Build Status](https://github.com/mogeldev/unfold-jellyfin-player/actions/workflows/build.yml/badge.svg)](https://github.com/mogeldev/unfold-jellyfin-player/actions/workflows/build.yml)

A lean desktop player for [Jellyfin](https://jellyfin.org). It only shows your library; playback is done by an embedded mpv (libmpv). No video code of its own, no transcoding.

- 5 columns: libraries → content → details → episodes → tracks / play
- Several files for one title (e.g. 2160p and 1080p): pick the version, each with its own video, audio and subtitle tracks
- Search (`/`), A–Z letter bar, full keyboard control
- Themes: terminal, nord, blueprint, oled (true black, warm colours, burn-in protection)
- Languages: English, German, French, Spanish, Portuguese (Portugal and Brazil), Chinese (Simplified and Traditional). Translations are welcome: copy `web/locales/en.js`, translate the values and add a `<script>` line in `web/index.html`
- Sign in with user name and password or with Quick Connect (Jellyfin 10.9 or newer): no typing of a password on the TV
- Watched state and progress are reported back to the server; playback resumes where you left off
- Book-style page-turn animations when opening columns and when starting or leaving playback

Windows 10/11 is the main platform (written in Rust, WebView2, mpv embedded in the window); Android is experimental.

## Download

From [Releases](https://github.com/mogeldev/unfold-jellyfin-player/releases/latest):
- `Unfold-Setup-<version>.exe`: Windows 10/11 (64-bit) installer (per user, no admin rights)
- `Unfold-<version>-portable.zip`: unzip anywhere and start `Unfold\Unfold.exe`; settings are kept in `%APPDATA%\unfold`
- `Unfold-<version>-android-<abi>.apk`: phones and tablets with Android 7+ (experimental); most need `arm64-v8a`, older ones `armeabi-v7a`
- `Unfold-<version>-android-tv-<abi>.apk`: Android TV 7+ and Fire TV with Fire OS 6+ (experimental); many TV sticks need `armeabi-v7a`. It installs over the phone version and keeps the sign-in. Fire TV sticks with Vega OS cannot run Android apps

On Android, the system's WebView must be version 88 or newer.

### Windows Defender warning

The exe is not code-signed, so Defender's machine-learning check may wrongly flag a new version as a trojan. Restore it under Windows Security → Protection history → Actions → Restore (and allow it), or report it as a false positive at <https://www.microsoft.com/wdsi/filesubmission>.

## Licence

Unfold is under the [MIT licence](LICENSE). The Windows downloads include libmpv, which is under the GPL-3.0: see
[licenses/libmpv.txt](licenses/libmpv.txt) (in the app folder: `lib\libmpv.txt`).

## Run from source

```
winget install Rustlang.Rustup   # plus Visual Studio Build Tools (C++ and Windows SDK)
.\tools\fetch_libmpv.ps1         # once, needs 7-Zip
cargo run                        # JF_DEBUG=1 for dev tools
cargo test                       # and: node --test "tests/*.test.mjs"
```

## Build the installer and the portable zip (Windows)

```
winget install JRSoftware.InnoSetup
.\tools\fetch_libmpv.ps1         # once, if lib\libmpv-2.dll is missing
.\tools\make_installer.ps1      # installer\out\Unfold-Setup-<version>.exe + Unfold-<version>-portable.zip
```

## Android (experimental)

The same UI in a WebView; one column fills the screen on a phone, two in landscape or on a tablet in portrait (tap to move on, swipe or Back to go back). Playback is done by [unfold-mpv](https://github.com/mogeldev/unfold-mpv) (an mpvKt fork), built into the app as a git submodule: the chosen tracks, resume, touch controls and the player's own settings (Settings → Player settings).

The TV version has the same UI, used with the remote: arrows move the orange frame, resting on a title shows its cover and description, OK opens or plays, Back goes one column left. During playback ←→ seek, OK pauses, ↑↓ bring up the controls.

```
git submodule update --init     # android/mpvkt
cd android
./gradlew assembleRelease       # needs the Android SDK (ANDROID_HOME); APKs per ABI in app/build/outputs/apk/mobile/release/ and …/tv/release/
```

## More

Design, server calls and known limitations: [ARCHITECTURE.md](ARCHITECTURE.md).
The password is never stored, only the token (Windows Credential Manager, otherwise the config file).
