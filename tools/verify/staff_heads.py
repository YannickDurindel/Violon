# Independent check of an engraved violin staff, used to verify OMR / hand-typed songs against the PDF.
# Finds the note heads in a rendered page (a crop of ONE system) and reads their pitch from their vertical
# position relative to the five staff lines. It does not use the OMR, so it is a second opinion.
#
#   pdftoppm -r 360 -png page.pdf p            # render the page
#   (crop one system with PIL)  ->  system.png
#   python3 tools/verify/staff_heads.py system.png
#
# Limits: hard-coded to the key of D major (F# and C#) -- change `pitch()` for other keys; hollow heads
# (whole and half notes) are not detected; it checks pitches and their order, not rhythm.
# Filter the result with: height >= 0.3*space, width <= 1.6*space (drops beams and barlines).
import sys
from PIL import Image
from collections import deque

def analyse(path, thr=110, debug=False):
    im = Image.open(path).convert("L"); W, H = im.size
    px = im.load()
    dark = [[1 if px[x, y] < thr else 0 for x in range(W)] for y in range(H)]
    # staff lines: rows with a very long dark run
    rowsum = [sum(r) for r in dark]
    cand = [y for y in range(H) if rowsum[y] > 0.55 * W]
    lines = []
    for y in cand:
        if lines and y - lines[-1][-1] <= 2: lines[-1].append(y)
        else: lines.append([y])
    ys = [sum(g) / len(g) for g in lines]
    if len(ys) < 5: return None, ys
    # keep the 5 most evenly spaced consecutive lines
    best = None
    for i in range(len(ys) - 4):
        g = ys[i:i + 5]; sp = [g[j + 1] - g[j] for j in range(4)]
        score = max(sp) - min(sp)
        if best is None or score < best[0]: best = (score, g)
    g = best[1]; space = (g[4] - g[0]) / 4
    top, bottom = g[0], g[4]
    # erase staff lines (keep pixels that are part of heads: only erase if thin vertically)
    for y0 in [int(round(v)) for v in g]:
        for y in range(y0 - 2, y0 + 3):
            if 0 <= y < H:
                for x in range(W):
                    if dark[y][x]:
                        above = dark[y - 3][x] if y - 3 >= 0 else 0
                        below = dark[y + 3][x] if y + 3 < H else 0
                        if not (above and below): dark[y][x] = 0
    # erode with a (2r+1)x(2r+1) box to remove stems, slurs and beam ends; keep heads
    r = max(2, int(space * 0.22))
    def erode(a):
        out = [[0] * W for _ in range(H)]
        # integral image
        S = [[0] * (W + 1) for _ in range(H + 1)]
        for y in range(H):
            run = 0
            for x in range(W):
                run += a[y][x]; S[y + 1][x + 1] = S[y][x + 1] + run
        for y in range(r, H - r):
            for x in range(r, W - r):
                tot = S[y + r + 1][x + r + 1] - S[y - r][x + r + 1] - S[y + r + 1][x - r] + S[y - r][x - r]
                if tot == (2 * r + 1) ** 2: out[y][x] = 1
        return out
    e = erode(dark)
    # connected components of the eroded image -> head centres
    seen = [[0] * W for _ in range(H)]; heads = []
    for y in range(H):
        for x in range(W):
            if e[y][x] and not seen[y][x]:
                q = deque([(x, y)]); seen[y][x] = 1; pts = []
                while q:
                    cx, cy = q.popleft(); pts.append((cx, cy))
                    for dx, dy in ((1,0),(-1,0),(0,1),(0,-1)):
                        nx, ny = cx + dx, cy + dy
                        if 0 <= nx < W and 0 <= ny < H and e[ny][nx] and not seen[ny][nx]:
                            seen[ny][nx] = 1; q.append((nx, ny))
                xs = [p[0] for p in pts]; yy = [p[1] for p in pts]
                w = max(xs) - min(xs) + 1; h = max(yy) - min(yy) + 1
                heads.append((sum(xs) / len(xs), sum(yy) / len(yy), w, h, len(pts)))
    # heads: reasonably compact blobs
    heads = [hd for hd in heads if hd[4] >= 6 and hd[3] <= space * 1.3]
    heads.sort()
    return dict(space=space, bottom=bottom, top=top, heads=heads), ys

NAMES = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]
def pitch(y, bottom, space):
    step = round((bottom - y) / (space / 2))            # 0 = E4 on the bottom line
    diat = ["E","F","G","A","B","C","D"]
    letter_idx = (2 + step)                              # E=index 2 in C D E F G A B
    octave = 4 + (letter_idx // 7)
    letter = "CDEFGAB"[letter_idx % 7]
    name = letter + ("#" if letter in "FC" else "")      # D major: F# C#
    return f"{name}{octave}", step

if __name__ == "__main__":
    res, ys = analyse(sys.argv[1])
    if not res: print("no staff", ys); sys.exit()
    print("space", round(res["space"], 1), "lines", [round(v) for v in ys][:6], "heads", len(res["heads"]))
    print(" ".join(pitch(h[1], res["bottom"], res["space"])[0] for h in res["heads"]))
