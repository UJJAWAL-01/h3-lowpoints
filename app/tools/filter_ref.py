"""Reference for the explorer's filters (phase 8.4): which depressions each filter keeps, in Python.

    python -I app/tools/filter_ref.py PACKS_WORK OUT_JSON [REGION ...]

PACKS_WORK holds packs.bin, extras.bin and evidence.bin with their index files (the folder the explorer
data were built in). For each region (default: Houston, New York City, Austin) and each filter key in
KEYS, it writes the dataset ids kept, sorted. app/tools/gis_test.mjs compares them with the explorer's
(src/filters.js in the browser). The rules are written here again from their description in
src/filters.js and docs/explorer.md, not translated from the JavaScript:

- depth and volume when full, between the bounds given (either end open), m and m³;
- fills in: the 24-hour storm that fills it (years; inf: not even the 1,000-year storm) between the
  bounds; a depression where it is not known (NaN) is left out by any fills filter;
- landlocked / likely drained: the dataset's drained flag (pack flags bit 1);
- road features: road class 1 or 2 (extras.bin); none / only;
- grades A to D, N for no evidence (evidence.bin grade 0).
"""
import gzip
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_sim import read_pack  # noqa: E402

REGIONS = ["84446cbffffffff", "842a107ffffffff", "84489e3ffffffff"]   # Houston, New York City, Austin
KEYS = ["undrained", "ab", "d0.5-2", "d2-", "v1000-", "v-500", "y2-100", "y-10", "yinf-", "land", "drain",
        "noroad", "road", "gABN", "gCD", "gN", "drain_road", "d1-_v500-50000_y-10_land_noroad_gAB"]
PRESETS = {"undrained": "land_noroad", "ab": "gAB"}


def parse(key):
    f = {}
    for part in PRESETS.get(key, key).split("_"):
        if part[0] in "dvy" and "-" in part:
            lo, hi = part[1:].split("-")
            f[part[0]] = (float(lo) if lo else None, float(hi) if hi else None)    # float("inf") reads inf
        elif part in ("land", "drain"):
            f["drainage"] = part
        elif part in ("noroad", "road"):
            f["road"] = part
        elif part.startswith("g"):
            f["grades"] = set(part[1:])
        else:
            raise ValueError(key)
    return f


def within(x, lo, hi):
    ok = np.ones(len(x), dtype=bool)
    if lo is not None:
        ok &= x >= lo
    if hi is not None:
        ok &= x <= hi
    return ok


def kept(f, p, road, grade):
    n = len(p["id"])
    last = p["count"].astype(np.int64) - 1
    keep = np.ones(n, dtype=bool)
    if "d" in f:
        keep &= within(p["depths"][np.arange(n), last].astype(float), *f["d"])
    if "v" in f:
        keep &= within(p["vols"][np.arange(n), last].astype(float), *f["v"])
    if "y" in f:
        y = p["fills_in_years"].astype(float)
        keep &= ~np.isnan(y) & within(y, *f["y"])
    drained = (p["flags"] & 1) == 1
    if f.get("drainage") == "land":
        keep &= ~drained
    elif f.get("drainage") == "drain":
        keep &= drained
    if "road" in f and road is not None:
        keep &= (road == 0) if f["road"] == "noroad" else (road > 0)
    if "grades" in f and grade is not None:
        letter = np.array(list("NABCD"))[grade]
        keep &= np.isin(letter, sorted(f["grades"]))
    return keep


def section(work, name, region, n):
    idx = json.loads((work / f"{name}_index.json").read_text())
    entry = idx["regions"].get(region)
    if entry is None:
        return None
    off, ln = entry[0], entry[1]
    with open(work / idx["file"], "rb") as fh:
        fh.seek(off)
        raw = gzip.decompress(fh.read(ln))
    if name == "extras":
        return np.frombuffer(raw, "u1", n, 8 * n)                 # rim f4, road_m f4, road u1
    return np.frombuffer(raw, "u1", n, 8 * n)                     # fields u1 x n each; grade is the 9th


def main():
    work, out = Path(sys.argv[1]), Path(sys.argv[2])
    regions = sys.argv[3:] or REGIONS
    index = json.loads((work / "index.json").read_text())
    result = {"keys": KEYS, "regions": {}}
    with open(work / index["file"], "rb") as fh:
        for region in regions:
            off, ln = index["packs"][region][:2]
            fh.seek(off)
            p = read_pack(fh.read(ln))
            n = len(p["id"])
            road, grade = section(work, "extras", region, n), section(work, "evidence", region, n)
            ids = p["id"].astype(np.int64)
            result["regions"][region] = {"n": n, "extras": road is not None, "evidence": grade is not None,
                                         "kept": {k: sorted(str(i) for i in ids[kept(parse(k), p, road, grade)]) for k in KEYS}}
    out.write_text(json.dumps(result))
    for r, v in result["regions"].items():
        print(r, v["n"], {k: len(x) for k, x in v["kept"].items()})


if __name__ == "__main__":
    main()
