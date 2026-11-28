"""Staff / system / barline detection on a grayscale page (numpy uint8 array). Pure functions."""
import numpy as np

DARK = 150


def longest_run(mask, gap=6):
    """(start, end) of the longest run of True in `mask`, bridging gaps shorter than `gap` px."""
    xs = np.flatnonzero(mask)
    if xs.size == 0:
        return 0, 0
    breaks = np.flatnonzero(np.diff(xs) > gap)
    starts = np.concatenate(([0], breaks + 1))
    ends = np.concatenate((breaks, [xs.size - 1]))
    k = int(np.argmax(xs[ends] - xs[starts]))
    return int(xs[starts[k]]), int(xs[ends[k]])


def line_rows(gray, min_frac=0.3, min_w_frac=0.18):
    """Return [(y_center, x0, x1, ytop, ybot)] for horizontal staff-line candidates:
    rows holding many dark pixels, grouped into thin bands."""
    dark = gray < DARK
    h, w = dark.shape
    proj = dark.sum(axis=1).astype(float)
    mx = proj.max() if proj.size else 0
    if mx < w * 0.15:
        return []
    thr = max(w * min_w_frac, mx * min_frac)
    cand = proj >= thr
    lines = []
    y = 0
    while y < h:
        if cand[y]:
            y2 = y
            while y2 + 1 < h and cand[y2 + 1]:
                y2 += 1
            if y2 - y < 9:  # a staff line is thin (boxes / thick rules are not)
                seg = dark[y:y2 + 1].any(axis=0)
                a, b = longest_run(seg)
                lines.append(((y + y2) / 2.0, a, b, y, y2))
            y = y2 + 1
        else:
            y += 1
    return lines


def find_staves(lines, tol=0.22):
    """Group consecutive lines into 5-line staves with equal spacing."""
    staves = []
    i = 0
    n = len(lines)
    while i + 4 < n:
        ys = [lines[i + k][0] for k in range(5)]
        gaps = np.diff(ys)
        d = float(np.median(gaps))
        if d >= 5 and np.all(np.abs(gaps - d) <= max(1.5, tol * d)):
            seg = lines[i:i + 5]
            x0 = int(np.median([s[1] for s in seg]))
            x1 = int(np.median([s[2] for s in seg]))
            staves.append(dict(top=ys[0], bottom=ys[4], d=(ys[4] - ys[0]) / 4.0, x0=x0, x1=x1))
            i += 5
        else:
            i += 1
    return staves


def connected(gray, a, b):
    """True if staves a (above) and b (below) are joined by a system barline / brace at their left edge."""
    x0 = int(min(a['x0'], b['x0']))
    y0 = int(a['bottom']) + 1
    y1 = int(b['top']) - 1
    if y1 - y0 < 3:
        return True
    band = gray[y0:y1, max(0, x0 - 1):x0 + 4] < DARK
    col = band.mean(axis=0)
    return bool(col.max() > 0.9)


def group_systems(gray, staves):
    systems = []
    for s in staves:
        if systems and connected(gray, systems[-1][-1], s):
            systems[-1].append(s)
        else:
            systems.append([s])
    return systems


def blank_cut(ink_rows, lo, hi, prefer):
    """Cut row in [lo, hi): centre of the blank run (weighted by length, nearness to `prefer`),
    else the row with least ink."""
    lo = int(max(0, lo))
    hi = int(min(len(ink_rows), hi))
    if hi - lo < 3:
        return int(prefer)
    seg = ink_rows[lo:hi] <= 0
    runs = []
    i = 0
    while i < len(seg):
        if seg[i]:
            j = i
            while j + 1 < len(seg) and seg[j + 1]:
                j += 1
            if j - i + 1 >= 2:
                runs.append((lo + (i + j) // 2, j - i + 1))
            i = j + 1
        else:
            i += 1
    if runs:
        return max(runs, key=lambda r: r[1] - 0.15 * abs(r[0] - prefer))[0]
    return lo + int(np.argmin(ink_rows[lo:hi]))


def barlines(gray, top, bottom, d, x_from, x_to):
    """x positions (gray coordinates) of barlines: thin vertical dark runs crossing the whole staff,
    checked in the four spaces between lines (stems seldom span all of them)."""
    t = int(round(top))
    b = int(round(bottom))
    dark = gray[t:b + 1, x_from:x_to] < DARK
    h = b - t
    rows = [int(round(h * (k + 0.5) / 4)) for k in range(4)]
    full = np.array([dark[r] for r in rows]).all(axis=0)
    cover = dark.mean(axis=0) > 0.9
    xs = np.flatnonzero(full & cover)
    groups = []
    for x in xs:
        if groups and x - groups[-1][-1] <= max(2, d * 0.7):
            groups[-1].append(x)
        else:
            groups.append([x])
    res = []
    for g in groups:
        if g[-1] - g[0] + 1 > d * 0.9:
            continue
        res.append(int(x_from + (g[0] + g[-1]) / 2))
    return res
