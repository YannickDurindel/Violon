#!/usr/bin/env python3
"""Compare a playable song of the app with its PDF, independently of the OMR.

  python3 tools/verify/check_song.py Partitions/Red-Apple-Rag.pdf red-apple-rag [--pages 1-2] [--dpi 300]

Method: render the pages, find the five-line staves, keep the FIRST staff of each system (the violin line of a
violin+piano score), detect the note heads (blob analysis, beams/stems/lines removed) and read each head's
diatonic position (letter + octave) from its height on the staff. The sequence is compared with the song's notes
(letters + octaves; accidentals are NOT compared because the key signature is not read).
Limits: hollow heads (half and whole notes) and heads touching each other are not detected reliably, so the
detected list is usually a little SHORTER than the song; rhythm is not checked. Treat it as a second opinion.
"""
import sys, json, subprocess, tempfile, os, difflib, argparse, re
from collections import deque
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LETTERS = "CDEFGAB"

def song_letters(song_id):
    songs = json.load(open(os.path.join(ROOT, "data/songs.json")))
    e = next(s for s in songs if s["id"] == song_id)
    sys.path.insert(0, ROOT)
    out = subprocess.run(["node", "-e", """
      import('./js/play/library.js').then(async ({loadSong})=>{
        const fs=await import('node:fs');
        const e=JSON.parse(fs.readFileSync('data/songs.json','utf8')).find(s=>s.id==process.argv[1]);
        const s=await loadSong(e,{fetchBytes:async p=>new Uint8Array(fs.readFileSync(p))});
        console.log(JSON.stringify({title:s.title,notes:s.notes.map(n=>n.midi),bpb:s.beatsPerBar,beats:s.totalBeats}));
      })""", song_id], cwd=ROOT, capture_output=True, text=True)
    d = json.loads(out.stdout)
    # MIDI -> letter+octave (sharps spelled as the natural letter below; flats as the letter above is ambiguous: use sharp spelling)
    pc_letter = {0:"C",1:"C",2:"D",3:"D",4:"E",5:"F",6:"F",7:"G",8:"G",9:"A",10:"A",11:"B"}
    return d, [f"{pc_letter[m%12]}{m//12-1}" for m in d["notes"]]

def render(pdf, dpi, pages):
    tmp = tempfile.mkdtemp()
    args = ["pdftoppm", "-r", str(dpi), "-gray", "-png"]
    if pages: args += ["-f", str(pages[0]), "-l", str(pages[1])]
    subprocess.run(args + [pdf, os.path.join(tmp, "p")], check=True)
    return [os.path.join(tmp, f) for f in sorted(os.listdir(tmp))]

def find_staves(im, thr=120):
    W, H = im.size
    b = im.point(lambda v: 255 if v < thr else 0).convert("L")
    frac = list(b.resize((1, H), Image.BOX).getdata())
    rows = [y for y in range(H) if frac[y] > 0.30 * 255 * 0.0 + 0.30 * 255]
    groups = []
    for y in rows:
        if groups and y - groups[-1][-1] <= 2: groups[-1].append(y)
        else: groups.append([y])
    ys = [sum(g) / len(g) for g in groups]
    staves, i = [], 0
    while i + 4 < len(ys):
        g = ys[i:i + 5]; sp = [g[j + 1] - g[j] for j in range(4)]
        if max(sp) - min(sp) <= 0.25 * (sum(sp) / 4) and 6 <= sum(sp) / 4 <= 40:
            staves.append(g); i += 5
        else: i += 1
    return staves

def systems(im, staves, thr=120):
    """First staff of each system: a staff is joined to the previous one when the page's left system line crosses the gap."""
    W, H = im.size; px = im.load()
    res = []
    for k, st in enumerate(staves):
        if k == 0: res.append(st); continue
        prev = staves[k - 1]
        # find the left edge of the staff, then test for a vertical line across the gap
        yy = int(st[0]); x = 0
        while x < W and px[x, yy] >= thr: x += 1
        gap = range(int(prev[4]) + 3, int(st[0]) - 2)
        joined = False
        for xx in range(max(0, x - 1), min(W, x + 8)):
            dk = sum(1 for y in gap if px[xx, y] < thr)
            if gap and dk / len(gap) > 0.9: joined = True; break
        if not joined: res.append(st)
    return res

def staff_heads(im, st, thr=110):
    W, H = im.size
    space = (st[4] - st[0]) / 4
    y0 = max(0, int(st[0] - 5 * space)); y1 = min(H, int(st[4] + 5 * space))
    band = im.crop((0, y0, W, y1)); bw, bh = band.size; px = band.load()
    dark = [[1 if px[x, y] < thr else 0 for x in range(bw)] for y in range(bh)]
    lines = [int(round(v - y0)) for v in st]
    for ly in lines:
        for y in range(ly - 2, ly + 3):
            if 0 <= y < bh:
                for x in range(bw):
                    if dark[y][x]:
                        a = dark[y - 3][x] if y - 3 >= 0 else 0
                        b = dark[y + 3][x] if y + 3 < bh else 0
                        if not (a and b): dark[y][x] = 0
    left = 0
    while left < bw and not any(dark[ly][left] for ly in lines): left += 1
    r = max(2, int(space * 0.22))
    S = [[0] * (bw + 1) for _ in range(bh + 1)]
    for y in range(bh):
        run = 0
        for x in range(bw):
            run += dark[y][x]; S[y + 1][x + 1] = S[y][x + 1] + run
    seen = [[0] * bw for _ in range(bh)]
    def eroded(x, y):
        if x < r or y < r or x >= bw - r or y >= bh - r: return 0
        return 1 if S[y + r + 1][x + r + 1] - S[y - r][x + r + 1] - S[y + r + 1][x - r] + S[y - r][x - r] == (2 * r + 1) ** 2 else 0
    heads = []
    for y in range(bh):
        for x in range(bw):
            if not seen[y][x] and eroded(x, y):
                q = deque([(x, y)]); seen[y][x] = 1; pts = []
                while q:
                    cx, cy = q.popleft(); pts.append((cx, cy))
                    for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
                        nx, ny = cx + dx, cy + dy
                        if 0 <= nx < bw and 0 <= ny < bh and not seen[ny][nx] and eroded(nx, ny):
                            seen[ny][nx] = 1; q.append((nx, ny))
                xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
                w = (max(xs) - min(xs) + 1) / space; h = (max(ys) - min(ys) + 1) / space
                if len(pts) >= 6 and h >= 0.3 and w <= 1.8 and h <= 1.3:
                    cx = sum(xs) / len(xs)
                    if cx > left + 7 * space:                       # skip clef, key and time signature
                        heads.append((cx, sum(ys) / len(ys) + y0))
    heads.sort()
    out = []
    bottom = st[4]
    for x, y in heads:
        step = round((bottom - y) / (space / 2))                   # 0 = E4
        idx = 2 + step
        out.append(f"{LETTERS[idx % 7]}{4 + idx // 7}")
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf"); ap.add_argument("song")
    ap.add_argument("--dpi", type=int, default=300); ap.add_argument("--pages")
    a = ap.parse_args()
    pages = tuple(int(x) for x in a.pages.split("-")) if a.pages else None
    info, expected = song_letters(a.song)
    detected = []
    for pimg in render(a.pdf, a.dpi, pages):
        im = Image.open(pimg).convert("L")
        sts = find_staves(im)
        for st in systems(im, sts):
            detected += staff_heads(im, st)
    sm = difflib.SequenceMatcher(a=expected, b=detected, autojunk=False)
    matched = sum(b.size for b in sm.get_matching_blocks())
    print(f"{a.song} ({info['title']}): song {len(expected)} notes | PDF heads detected {len(detected)} | "
          f"matched {matched} = {round(100*matched/max(1,len(expected)))} % of the song, {round(100*matched/max(1,len(detected)))} % of the detected heads")
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op != "equal":
            print(f"  {op:8} song[{i1}:{i2}]={' '.join(expected[i1:i2][:14])}{' …' if i2-i1>14 else ''}   pdf[{j1}:{j2}]={' '.join(detected[j1:j2][:14])}{' …' if j2-j1>14 else ''}")

if __name__ == "__main__":
    main()
