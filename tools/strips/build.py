#!/usr/bin/env python3
"""Build scrolling "strips" (one cropped violin staff per system) from the PDFs of data/pieces.json.

Usage (from the repository root):
    python3 tools/strips/build.py                 # all pieces, resumable (skips pieces already done)
    python3 tools/strips/build.py --only a-thousand-years --force
    python3 tools/strips/build.py --sheet 0       # also write contact sheet of batch 0 (6 pieces) to --debug dir
    python3 tools/strips/build.py --index-only    # rebuild data/strips/index.json + REPORT.md from the json files

Outputs: strips/<id>/<n>.webp, data/strips/<id>.json, data/strips/index.json, tools/strips/REPORT.md.
Needs: pdftoppm/pdftotext (poppler), Pillow, numpy.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import staves as st  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
TARGET_STAFF = 64          # px: height of the five-line staff in every output strip
BASE_DPI = 170
MIN_D = 13.0               # below this staff-space (px) the page is re-rendered at a higher dpi
WEBP_QUALITY = 88


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, **kw)


def render(pdf, dpi, outdir):
    outdir.mkdir(parents=True, exist_ok=True)
    for f in outdir.glob("*.png"):
        f.unlink()
    subprocess.run(["pdftoppm", "-r", str(dpi), "-gray", "-png", str(pdf), str(outdir / "p")],
                   check=True, capture_output=True)
    return sorted(outdir.glob("p-*.png"), key=lambda p: int(re.search(r"-(\d+)\.png$", p.name).group(1)))


def pdf_text(pdf):
    try:
        return run(["pdftotext", "-l", "2", "-layout", str(pdf), "-"]).stdout.decode("utf-8", "ignore")
    except Exception:
        return ""


def page_staves(gray):
    lines = st.line_rows(gray)
    sv = st.find_staves(lines)
    if len(sv) < 1:  # scans: lines are fainter / skewed, retry with lower thresholds
        lines = st.line_rows(gray, min_frac=0.18, min_w_frac=0.12)
        sv = st.find_staves(lines, tol=0.3)
    sv = [st.refine_extent(gray, s) for s in sv]
    if sv:   # ragged line ends come from skew / faint scans: align near-full-width staves on the page's margins
        w = gray.shape[1]
        r = float(np.percentile([s['x1'] for s in sv], 90 if len(sv) >= 3 else 100))
        l = float(np.percentile([s['x0'] for s in sv], 10 if len(sv) >= 3 else 0))
        for s in sv:
            t, b = int(s['top']) - 4, int(s['bottom']) + 5
            if 0 <= r - s['x1'] < 0.08 * w and r - s['x1'] > 1:
                # only stretch when staff lines really continue there (a short last system keeps its own end)
                if (gray[t:b, s['x1']:int(r)] < st.DARK).mean() > 0.12:
                    s['x1'] = int(r)
            if 0 <= s['x0'] - l < 0.03 * w and s['x0'] - l > 1:
                if (gray[t:b, int(l):s['x0']] < st.DARK).mean() > 0.12:
                    s['x0'] = int(l)
    if len(sv) >= 3:   # drop staves whose size is far from the page's typical staff (beams, thick rules mistaken for lines)
        md = float(np.median([s['d'] for s in sv]))
        sv = [s for s in sv if 0.55 * md <= s['d'] <= 1.8 * md]
    return sv


def analyse(pages):
    """pages: list of gray arrays -> list of per-page (staves, systems)."""
    out = []
    for g in pages:
        sv = page_staves(g)
        out.append((sv, st.group_systems(g, sv)))
    return out


def crop_strip(g, sv_all, s):
    """Crop one staff `s` (with its dynamics, ledger lines, text) out of page `g`. Returns (array, info)."""
    h, w = g.shape
    d = s['d']
    idx = next(i for i, x in enumerate(sv_all) if x is s)
    prev = sv_all[idx - 1] if idx > 0 else None
    nxt = sv_all[idx + 1] if idx + 1 < len(sv_all) else None
    xa = int(max(0, s['x0'] - 4))
    xb = int(min(w, s['x1'] + 5))
    ink = ((g[:, xa + int(d * 0.8):xb] < st.DARK).sum(axis=1) >= 2).astype(int)
    # top
    lo = max((prev['bottom'] + 1) if prev else 0, s['top'] - 9 * d)
    hi = s['top'] - 0.6 * d
    pref = (lo + hi) / 2
    # stay close to the staff when there is no neighbour above (title block / page margin)
    top = st.blank_cut(ink, lo, hi, pref, fallback=s['top'] - 5 * d) if hi > lo + 3 else int(s['top'] - 2 * d)
    # bottom
    lo2 = s['bottom'] + 0.6 * d
    hi2 = min((nxt['top'] - 1) if nxt else h, s['bottom'] + 9 * d)
    pref2 = (lo2 + hi2) / 2
    bottom = st.blank_cut(ink, lo2, hi2, pref2, fallback=s['bottom'] + 5 * d) if hi2 > lo2 + 3 else int(s['bottom'] + 2 * d)
    top = int(max(0, min(top, s['top'] - 2.5 * d)))
    bottom = int(min(h, max(bottom, s['bottom'] + 2.5 * d)))
    return (xa, top, xb, bottom)


def normalise(arr, white):
    a = arr.astype(np.float32)
    a = np.clip(a * (255.0 / max(white, 1)), 0, 255)
    return a.astype(np.uint8)


def process_piece(piece, args):
    pid = piece['id']
    pdf = ROOT / "Partitions" / piece['file']
    res = dict(pieceId=pid, file=piece['file'], pages=0, systems=[], warnings=[], status="ok")
    cache = Path(args.cache) / pid
    pngs = render(pdf, BASE_DPI, cache)
    res['pages'] = len(pngs)
    dpi = BASE_DPI
    grays = [st.deskew(np.array(Image.open(p).convert("L")))[0] for p in pngs]
    an = analyse(grays)
    ds = [s['d'] for sv, _ in an for s in sv]
    if not ds:
        res['status'] = "needs-review"
        res['warnings'].append("aucune portée détectée (scan incliné, page tournée ou PDF non musical)")
        return res, []
    md = float(np.median(ds))
    if md < MIN_D:
        dpi = int(BASE_DPI * 15.0 / md)
        pngs = render(pdf, dpi, cache)
        grays = [st.deskew(np.array(Image.open(p).convert("L")))[0] for p in pngs]
        an = analyse(grays)
        ds = [s['d'] for sv, _ in an for s in sv]
        md = float(np.median(ds))
    res['dpi'] = dpi
    res['staffHeightPx'] = round(4 * md, 1)
    text = pdf_text(pdf)
    title = (piece.get('title', '') + " " + piece['file']).lower()
    has_violin = bool(re.search(r"viol", text.lower())) or "violin" in title or "violon" in title
    counts = [len(sy) for _, systems in an for sy in systems]
    if re.search(r"piano", title) and not has_violin and "score" not in title:
        res['status'] = "unsupported"
        res['warnings'].append("partition de piano seul")
        return res, []
    if "guitar" in title or "guitare" in title:
        res['status'] = "unsupported"
        res['warnings'].append("partition de guitare / accompagnement")
        return res, []
    # a violin line printed apart from its piano (grand staff = 2 joined staves): keep the 1-staff systems only
    drop2 = 1 in counts and 2 in counts
    if drop2:
        res['warnings'].append("systèmes de piano (2 portées reliées) ignorés")
        counts = [c for c in counts if c != 2]
    maxc = max(counts) if counts else 0
    if maxc >= 3:
        res['warnings'].append(f"partition à plusieurs portées ({maxc} par système) : première portée conservée")
    elif maxc == 2:
        res['warnings'].append("systèmes à 2 portées : première portée conservée (violon + piano ou duo)")
        if not has_violin:
            res['status'] = "needs-review"
            res['warnings'].append("2 portées par système sans mention du violon : peut-être piano seul")
    strips = []
    for pi, (g, (sv, systems)) in enumerate(zip(grays, an), start=1):
        white = float(np.percentile(g[::4, ::4], 60))
        for sy in systems:
            if drop2 and len(sy) == 2:
                continue
            s = sy[0]
            if abs(s['d'] - md) > 0.35 * md and len(sy) == 1 and False:
                pass
            box = crop_strip(g, sv, s)
            xa, ya, xb, yb = box
            crop = normalise(g[ya:yb, xa:xb], white)
            sc = TARGET_STAFF / (4 * s['d'])      # scale each strip by its own staff size
            im = Image.fromarray(crop)
            nw = max(1, round(im.width * sc))
            nh = max(1, round(im.height * sc))
            im = im.resize((nw, nh), Image.LANCZOS)
            bars_px = st.barlines(g, s['top'], s['bottom'], s['d'], xa, xb)
            bars = [round((x - xa) * sc) for x in bars_px]
            first_x = round((s['x0'] - xa) * sc)
            bars = [b for b in bars if b > first_x + 0.8 * TARGET_STAFF / 4 * 2]
            strips.append(dict(
                im=im, page=pi, y=int(ya), width=nw, height=nh,
                staffTop=round((s['top'] - ya) * sc, 1), staffHeight=round((s['bottom'] - s['top']) * sc, 1),
                bars=bars, staffStart=first_x, nstaves=len(sy), d=s['d']))
    if not strips:
        res['status'] = "needs-review"
        res['warnings'].append("aucun système trouvé")
        return res, []
    kd = [x['d'] for x in strips]
    spread = float(np.std(kd) / np.median(kd))
    if spread > 0.12:
        res['warnings'].append(f"tailles de portée très variables ({spread:.2f}) : vérifier que c'est bien la portée du violon")
        if res['status'] == "ok":
            res['status'] = "needs-review"
    tall = [i + 1 for i, x in enumerate(strips) if x['height'] > 5.0 * x['staffHeight']]
    if tall:
        res['warnings'].append(f"bandes très hautes (fuite d'une autre portée ?) : {tall[:6]}")
        if res['status'] == "ok":
            res['status'] = "needs-review"
    return res, strips


def save_piece(res, strips, args):
    pid = res['pieceId']
    outdir = ROOT / "strips" / pid
    if outdir.exists():
        for f in outdir.glob("*"):
            f.unlink()
    systems = []
    if res['status'] != "unsupported" and strips:
        outdir.mkdir(parents=True, exist_ok=True)
        for n, s in enumerate(strips, start=1):
            rel = f"strips/{pid}/{n}.webp"
            s['im'].save(ROOT / rel, "WEBP", quality=WEBP_QUALITY, method=6)
            systems.append(dict(img=rel, width=s['width'], height=s['height'], staffTop=s['staffTop'],
                                staffHeight=s['staffHeight'], staffStart=s['staffStart'], bars=s['bars'],
                                page=s['page'], y=s['y']))
        sizes = [(ROOT / x['img']).stat().st_size for x in systems]
        if max(sizes) > 70_000:
            res['warnings'].append(f"bande volumineuse ({max(sizes) // 1024} Ko)")
    res['systems'] = systems
    (ROOT / "data" / "strips").mkdir(parents=True, exist_ok=True)
    (ROOT / "data" / "strips" / f"{pid}.json").write_text(json.dumps(res, ensure_ascii=False, separators=(",", ":")) + "\n")


def write_index(pieces):
    entries = []
    for p in pieces:
        f = ROOT / "data" / "strips" / f"{p['id']}.json"
        if not f.exists():
            entries.append(dict(id=p['id'], status="missing", strips=0, warnings=[]))
            continue
        d = json.loads(f.read_text())
        entries.append(dict(id=p['id'], title=p['title'], status=d['status'], strips=len(d['systems']),
                            pages=d['pages'], warnings=d['warnings']))
    (ROOT / "data" / "strips" / "index.json").write_text(json.dumps(entries, ensure_ascii=False, indent=0) + "\n")
    total = sum(f.stat().st_size for f in (ROOT / "strips").rglob("*.webp")) if (ROOT / "strips").exists() else 0
    cnt = {}
    for e in entries:
        cnt[e['status']] = cnt.get(e['status'], 0) + 1
    lines = ["# Rapport d'extraction des bandes (strips)", "",
             f"Total : {len(entries)} pièces — " + ", ".join(f"{k} : {v}" for k, v in sorted(cnt.items())) +
             f" — images : {total / 1e6:.1f} Mo", "",
             "## À vérifier ou non supportées", ""]
    for e in entries:
        if e['status'] in ("needs-review", "unsupported", "missing"):
            lines.append(f"- `{e['id']}` ({e['status']}) : " + "; ".join(e['warnings']))
    lines += ["", "## Toutes les pièces", "", "| id | statut | bandes | avertissements |", "|---|---|---|---|"]
    for e in entries:
        lines.append(f"| {e['id']} | {e['status']} | {e['strips']} | {'; '.join(e['warnings'])} |")
    (ROOT / "tools" / "strips" / "REPORT.md").write_text("\n".join(lines) + "\n")


def contact_sheet(ids, path, per_piece=4, cell_w=900):
    cells = []
    from PIL import ImageDraw
    for pid in ids:
        f = ROOT / "data" / "strips" / f"{pid}.json"
        d = json.loads(f.read_text()) if f.exists() else {"systems": [], "status": "?", "warnings": []}
        ims = []
        for s in d['systems'][:per_piece]:
            im = Image.open(ROOT / s['img']).convert("L")
            if im.width > cell_w:
                im = im.resize((cell_w, round(im.height * cell_w / im.width)), Image.LANCZOS)
            ims.append(im)
        hh = 22 + sum(i.height + 4 for i in ims) + 4
        cell = Image.new("L", (cell_w, max(hh, 40)), 235)
        dr = ImageDraw.Draw(cell)
        dr.text((4, 4), f"{pid} [{d['status']}] {len(d['systems'])} bandes {' | '.join(d['warnings'])[:90]}", fill=0)
        y = 22
        for im in ims:
            cell.paste(im, (0, y))
            y += im.height + 4
        cells.append(cell)
    cols = 2
    rows = [cells[i:i + cols] for i in range(0, len(cells), cols)]
    H = sum(max(c.height for c in r) + 6 for r in rows)
    sheet = Image.new("L", (cols * (cell_w + 6), H), 160)
    y = 0
    for r in rows:
        for i, c in enumerate(r):
            sheet.paste(c, (i * (cell_w + 6), y))
        y += max(c.height for c in r) + 6
    sheet.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--cache", default=os.path.join(tempfile.gettempdir(), "violon-strips-cache"))
    ap.add_argument("--sheet", type=int, nargs="*", help="batch numbers (6 pieces each) to write as contact sheets")
    ap.add_argument("--debug", default=os.path.join(tempfile.gettempdir(), "violon-strips-sheets"))
    ap.add_argument("--shard", default="0/1", help="i/n: process only pieces with index %% n == i (run n workers)")
    ap.add_argument("--index-only", action="store_true")
    args = ap.parse_args()
    pieces = json.loads((ROOT / "data" / "pieces.json").read_text())
    if not args.index_only:
        si, sn = (int(x) for x in args.shard.split("/"))
        for pi_, p in enumerate(pieces):
            if pi_ % sn != si:
                continue
            if args.only and p['id'] not in args.only:
                continue
            f = ROOT / "data" / "strips" / f"{p['id']}.json"
            if f.exists() and not args.force:
                continue
            try:
                res, strips = process_piece(p, args)
            except Exception as e:  # keep going: one broken PDF must not stop the batch
                res, strips = dict(pieceId=p['id'], file=p['file'], pages=0, systems=[], warnings=[f"erreur : {e}"], status="needs-review"), []
            save_piece(res, strips, args)
            print(f"{p['id']:55s} {res['status']:12s} {len(res['systems']):3d} strips  {'; '.join(res['warnings'])[:100]}", flush=True)
    write_index(pieces)
    if args.sheet is not None:
        os.makedirs(args.debug, exist_ok=True)
        ids = [p['id'] for p in pieces]
        for b in args.sheet:
            contact_sheet(ids[b * 6:b * 6 + 6], os.path.join(args.debug, f"sheet-{b:02d}.png"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
