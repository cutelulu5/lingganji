#!/usr/bin/env python3
"""Build the Android noun lookup data from a pinned, MIT licensed dictionary.

Usage: python3 tools/build_lexicon.py /path/to/jieba-0.42.1.tar.gz
The project already includes the result, so Android builds are offline from this data source.
"""

import gzip
import io
import re
import sys
import tarfile
from hashlib import sha256
from pathlib import Path

EXPECTED = "055ca12f62674fafed09427f176506079bc135638a14e23e25be909131928db2"
ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "backend/app/words.tsv.gz"


def dictionary(archive):
    def rows(path):
        handle = archive.extractfile("jieba-0.42.1/jieba/" + path)
        with io.TextIOWrapper(handle, encoding="utf-8") as stream:
            for line in stream:
                yield line.strip().split()

    idf = {s: float(score) for s, score in rows("analyse/idf.txt")}
    selected = {}
    for word, freq, pos in rows("dict.txt"):
        if not re.fullmatch("[\u4e00-\u9fff]{2,7}", word):
            continue
        if pos not in ("n", "ns", "nt", "nz", "vn", "nr", "nrt", "nrfg", "l"):
            continue
        f = int(freq)
        if pos == "nr" and (len(word) < 3 or f < 20):
            continue
        if pos == "l" and (len(word) < 3 or f < 15):
            continue
        if f < (8 if len(word) == 2 else 3):
            continue
        rarity = idf.get(word, 7.5)
        if len(word) == 2 and rarity < 4.5:
            continue
        selected[word] = max(10, min(128, round(10 * rarity)))
    return selected


def main():
    source = Path(sys.argv[1])
    if sha256(source.read_bytes()).hexdigest() != EXPECTED:
        raise SystemExit("Requires the unmodified jieba-0.42.1 PyPI source distribution")
    with tarfile.open(source) as archive:
        entries = dictionary(archive)
    with gzip.GzipFile(str(TARGET), "wb", mtime=0) as out:
        for word, value in sorted(entries.items()):
            out.write(f"{word}\t{value}\n".encode())
    print(f"{len(entries)} words, {TARGET.stat().st_size} bytes")


if __name__ == "__main__":
    main()
