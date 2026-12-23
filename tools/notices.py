"""Recreate the in-app notices from pinned frontend and Android dependencies."""

import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
build = root / "android/app/build"
docs = root / "docs"
blocks = []


def block(title, text):
    blocks.append(title + "\n" + "-" * 56 + "\n" + text.strip())


def license_file(folder):
    for name in sorted(folder.iterdir()):
        if name.name.lower().startswith(("license", "copying", "licence")):
            if name.is_dir():
                return license_file(name)
            return name.read_text(encoding="utf-8")
    raise ValueError("No license found in " + str(folder))


block(
    "Android dependencies / Apache License 2.0",
    (build / "reports/runtime-libraries.txt").read_text()
    + """
AndroidX and Guava — The Android Open Source Project and Google
Kotlin, coroutines, annotations — JetBrains and Kotlin contributors
OkHttp and Okio — Square, Inc. and contributors
JSpecify — the JSpecify Authors
Tesseract4Android 4.9.0 — Copyright 2019 Adaptech s.r.o., Robert Pösel
https://github.com/adaptech-cz/Tesseract4Android/tree/4.9.0
Tesseract 5.5.1 and the tessdata_fast chi_sim and eng language data
https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd
OpenSSL 3.0.18 — The OpenSSL Project Authors
Gradle wrapper 8.11.1 (source distribution only)
The Apache License 2.0 is reproduced below.

Tesseract4Android also includes Leptonica 1.85.0, libpng 1.6.48
and libjpeg v9f with separate notices below.
This software is based in part on the work of the Independent JPEG Group.

Chaquopy 17.0.0 — Chaquo Ltd and contributors
Python 3.12.12 — Python Software Foundation and contributors
SQLite — public domain
jieba 0.42.1 — selected words and IDF scores from the project dictionaries
https://github.com/fxsjy/jieba
Noto Serif CJK SC Bold — subset, converted to WOFF2 for in-app titles
https://github.com/notofonts/noto-cjk
""",
)
for path in sorted((docs / "licenses").glob("*.txt")):
    if path.name == "remark-math-MIT.txt":
        continue  # Included in the versioned JavaScript group below.
    block(path.stem, path.read_text())
packages = sorted((build / "python/pip/release/common").glob("*.dist-info"))
if not packages:
    raise ValueError("Build :app:installReleasePythonRequirements first")
for folder in packages:
    block("Python / " + folder.name.split(".dist-info")[0], license_file(folder))

front = root / "frontend"
npm = json.loads((front / "package-lock.json").read_text())["packages"]
grouped = {}
for path, data in npm.items():
    if not path or data.get("dev"):
        continue
    directory = front / path
    meta = json.loads((directory / "package.json").read_text())
    # The npm tarball omits the monorepo license. Source at the release gitHead:
    # https://github.com/remarkjs/remark-math/blob/d5d0660b150810a535bbb07eac6cc96a4510aa24/license
    if (meta["name"], meta["version"]) == ("remark-math", "6.0.0"):
        text = (docs / "licenses" / "remark-math-MIT.txt").read_text()
    else:
        text = license_file(directory)
    grouped.setdefault(text, []).append(f"{meta['name']} {meta['version']}")
for text, names in grouped.items():
    block("JavaScript / " + ", ".join(names), text)
content = "\n\n\n".join(blocks) + "\n"
if len(content.encode()) > 1024 * 1024:
    raise ValueError("Android reader limit")
(docs / "THIRD_PARTY.txt").write_text(content)
print(f"{len(blocks)} notice groups, {len(content.encode())} bytes")
