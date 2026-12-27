"""Checks that the native libraries in the APKs load on the oldest Android version we promise (minSdk): every system
function they need must exist there. mpv-android-lib 0.2.1 needed two that Android only has since 9, and playing crashed.
Usage: python tools/check_native.py <folder with the APKs> <NDK folder>"""
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

apks, ndk = Path(sys.argv[1]), Path(sys.argv[2])
gradle = Path(__file__).resolve().parent.parent / "android/app/build.gradle"
API = re.search(r"minSdk (\d+)", gradle.read_text(encoding="utf-8"))[1]
TOOLS = next((ndk / "toolchains/llvm/prebuilt").iterdir())
ABIS = {"armeabi-v7a": "arm-linux-androideabi", "arm64-v8a": "aarch64-linux-android", "x86_64": "x86_64-linux-android"}


def symbols(lib: Path, kind: str) -> set[str]:
    out = subprocess.run([TOOLS / "bin/llvm-nm", "-D", kind, lib], capture_output=True, text=True, check=True).stdout
    # "w"/"v": weak, the library copes without them
    return {p[-1].split("@")[0] for p in map(str.split, out.splitlines()) if len(p) >= 2 and not (kind == "--undefined-only" and p[-2] in "wv")}


bad = 0
for abi, triple in ABIS.items():
    apk = next(apks.glob(f"*-{abi}-*.apk"))
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(apk) as z:
        libs = [Path(z.extract(n, tmp)) for n in z.namelist() if n.endswith(".so")]
        have = set().union(*(symbols(f, "--defined-only") for f in libs))
        system = set().union(*(symbols(f, "--defined-only") for f in (TOOLS / "sysroot/usr/lib" / triple / API).glob("*.so")
                               if f.name != "libc++.so"))  # a text file for the linker; the APK brings its own libc++
        if not libs or not system:
            sys.exit(f"{abi}: no libraries to compare")
        missing = sorted((f.name, s) for f in libs for s in symbols(f, "--undefined-only") - have - system)
    print(f"{abi}: {len(libs)} libraries, {len(missing)} functions missing on API {API}")
    for lib, name in missing:
        print(f"  {lib} needs {name}")
    bad += len(missing)
sys.exit(bad > 0)
