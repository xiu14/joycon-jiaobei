"""Parametric 3D-printable jiaobei (筊杯) around a Switch 1 Joy-Con: a domed
shell, a flat base and three big printed screws.

The Joy-Con lies with its buttons towards the domed back, so the stick sits
under the highest part of the dome and the wide body sits low, where the half
moon is widest. That is what lets the outline be one plain arc. NOTE: the
flat side is therefore the Joy-Con's BACK, the opposite of what the app
assumes for a bare Joy-Con.

Coordinates (mm): z = 0 is the flat side, z up into the dome; y = 0 is the
straight side; x runs along the Joy-Con, its top (ZL / ZR) at +x for the left
one and at -x for the right one. The outside is the same for both; the
screws are never mirrored, so every thread is right-handed.

Charging: undo the screws and take the Joy-Con out. The charging cable's plug
slides on from beyond the Joy-Con's bottom end, so a port for it would have to
cut through a tip.

Run:  hardware/.venv/bin/python hardware/jiaobei_two_part.py
Out:  hardware/out/print/*.stl   (print orientation)
      hardware/out/preview/*.stl (model coordinates, for preview.html)
"""

from __future__ import annotations

import shutil
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import manifold3d as mf
import numpy as np

# --- Joy-Con. 102 x 35.9 x 13.9 body and 28.4 overall are public figures (27
# measured with calipers). Corners, sticks and the SL / SR button were read off
# a straight-down photo, good to a millimetre or two.
JC_LEN, JC_WID, JC_BODY = 102.0, 35.9, 13.9
JC_OUTER_R = 14.0       # must not be rounder than the real part
FIT = 0.4
STICK_ZONE = 11.6       # button face to stick top
STICK_R = 9.5           # hole for the stick cap
STICK_SLOP = 2.5        # ... stretched this much each way along x
STICK_SLOP_Y = 0.5      # ... and across
STICK_FROM_TOP = {"L": 25.0, "R": 54.5}    # measured in the printed outline test
STICK_FROM_RAIL = {"L": 17.0, "R": 17.0}
TRIGGER_ZONE = 5.4      # room behind the back for ZL / ZR
TRIGGER_LEN = 28.0
BACK_GAP = 0.4          # between the Joy-Con's back and the base; pad with felt if it rattles

# --- Outline: disc cut by the straight side
HALF_LEN = 74.0         # to the tips before rounding
WIDTH = 67.0
HEIGHT = 40.0
DOME_IN = 30.0          # how far the arc side curves in by the top
STRAIGHT_IN = 24.0      # the same for the straight side (starts higher up)
TIP_BLEND = 5.0         # rounding where the arc meets the straight side
EDGE = 0.5              # small chamfer around the flat side
RAIL_WALL = 3.0         # straight side to rail

# --- Base and screws
SKIN = 1.8              # base under the trigger pocket
BASE = 4.4              # base thickness = height of the seam
SCREWS = [(-60.0, 11.5), (60.0, 11.5), (0.0, 53.0)]
THREAD_R, THREAD_E, PITCH = 5.2, 0.75, 4.0   # round thread: a circle of THREAD_R spun THREAD_E off centre
THREAD_FIT = 0.25       # radial clearance; the screw test tells whether to change it
TEST_FITS = (0.40, 0.55, 0.70)   # clearances in the screw test block; 0.25 seized after one turn
THREAD_LEN = 11.0       # inside the shell
HEAD_R, HEAD_RIM = 7.7, 1.0
SLOT_W, SLOT_D = 2.4, 1.8

# --- Pin hole over the rail button (SL / SR) nearest the top, to wake the Joy-Con
PIN_D = 2.0
WAKE_FROM_TOP = 24.3

MIN_WALL = 1.8
OUT = Path(__file__).resolve().parent / "out"

X1 = JC_LEN / 2 + FIT
Y0, Y1 = RAIL_WALL, RAIL_WALL + JC_WID + 2 * FIT
Z_BACK = SKIN + TRIGGER_ZONE
Z_FACE = Z_BACK + JC_BODY + FIT
Z_STICK = Z_FACE + STICK_ZONE
Z_RAIL = Z_BACK + JC_BODY / 2


# --- Outside -----------------------------------------------------------------
def inside(x, y, u, extra=0.0):
    """Negative inside the cross-section at height u * HEIGHT."""
    r = (HALF_LEN**2 + WIDTH**2) / (2 * WIDTH)
    arc_in = DOME_IN * (1 - np.sqrt(1 - u * u)) + extra
    straight_in = STRAIGHT_IN * (1 - np.sqrt(1 - u**5)) + extra
    a = np.hypot(x, y - (WIDTH - r)) - (r - arc_in)
    b = straight_in - y
    h = np.clip(0.5 + 0.5 * (a - b) / TIP_BLEND, 0, 1)
    return b + (a - b) * h + TIP_BLEND * h * (1 - h)


@lru_cache
def exterior(n=720, m=110) -> mf.Manifold:
    yc = WIDTH * 0.42
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    us = np.sin(np.linspace(0, np.pi / 2, m))
    levels = [(0.0, 0.0, EDGE), (EDGE, EDGE / HEIGHT, 0.0)]
    levels += [(u * HEIGHT, u, 0.0) for u in us if u * HEIGHT > EDGE + 0.05]
    rings = []
    for z, u, extra in levels:
        lo, hi = np.zeros(n), np.full(n, 200.0)
        for _ in range(48):
            mid = (lo + hi) / 2
            ins = inside(mid * np.cos(th), yc + mid * np.sin(th), u, extra) < 0
            lo, hi = np.where(ins, mid, lo), np.where(ins, hi, mid)
        rings.append(np.c_[lo * np.cos(th), yc + lo * np.sin(th), np.full(n, z)])
    k = len(rings)
    verts = np.vstack(rings + [[[0, yc, 0]], [[0, yc, levels[-1][0]]]]).astype(np.float32)
    i = np.arange(n)
    j = (i + 1) % n
    tris = []
    for q in range(k - 1):
        a, b = q * n, (q + 1) * n
        tris += [np.c_[a + i, a + j, b + j], np.c_[a + i, b + j, b + i]]
    tris += [np.c_[np.full(n, k * n), j, i], np.c_[np.full(n, k * n + 1), (k - 1) * n + i, (k - 1) * n + j]]
    return mf.Manifold(mf.Mesh(verts, np.vstack(tris).astype(np.uint32)))


# --- Helpers -----------------------------------------------------------------
def box(x0, x1, y0, y1, z0, z1):
    return mf.Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def cyl(x, y, z0, z1, r0, r1=None):
    return mf.Manifold.cylinder(z1 - z0, r0, r0 if r1 is None else r1).translate((x, y, z0))


def body_outline(inset=0.0) -> np.ndarray:
    """Joy-Con pocket outline: square on the rail side, rounded outside."""
    x, y0, y1 = X1 - inset, Y0 + inset, Y1 - inset
    r = max(JC_OUTER_R - inset, 0.3)
    a = np.linspace(0, np.pi / 2, 24)
    return np.vstack([
        [[-x, y0], [x, y0]],
        np.c_[x - r + r * np.cos(a), y1 - r + r * np.sin(a)],
        np.c_[-x + r - r * np.sin(a), y1 - r + r * np.cos(a)],
    ])


def prism(outline, z0, z1):
    return mf.CrossSection(outline).extrude(z1 - z0).translate((0, 0, z0))


def frustum(o0, z0, o1, z1):
    return mf.Manifold.hull_points(np.vstack([np.c_[o0, np.full(len(o0), z0)], np.c_[o1, np.full(len(o1), z1)]]))


def thread(z0, z1, grow=0.0):
    """Right-handed round thread around the z axis. The phase follows z, so a
    screw and its hole line up in the model whatever height each starts at."""
    turns = (z1 - z0) / PITCH
    c = mf.CrossSection.circle(THREAD_R + grow, 96).translate((THREAD_E, 0))
    return c.extrude(z1 - z0, int(turns * 48), turns * 360).rotate((0, 0, z0 / PITCH * 360)).translate((0, 0, z0))


# --- Inside ------------------------------------------------------------------
def stick_hole(side: str, z0, z1, r0, r1=None) -> mf.Manifold:
    s = 1 if side == "L" else -1
    sx, sy = s * (JC_LEN / 2 - STICK_FROM_TOP[side]), Y0 + FIT + STICK_FROM_RAIL[side]
    return mf.Manifold.batch_hull([
        cyl(sx + dx, sy + dy, z0, z1, r0, r1)
        for dx in (-STICK_SLOP, STICK_SLOP) for dy in (-STICK_SLOP_Y, STICK_SLOP_Y)])


def cavity(side: str) -> mf.Manifold:
    """Open towards the base. The ceiling slopes in at 45 degrees right from the
    pocket wall, so the shell prints open side down without supports: even a
    1.5 mm flat ledge here came out as loose strings. The Joy-Con's edge rests
    on the start of the slope."""
    rise = STICK_ZONE
    c = prism(body_outline(), BASE - 1, Z_FACE)
    c += frustum(body_outline(), Z_FACE - 0.01, body_outline(rise), Z_STICK)
    c += stick_hole(side, Z_FACE - 0.01, Z_STICK, STICK_R)
    c += stick_hole(side, Z_STICK - 0.01, Z_STICK + 3.0, STICK_R, STICK_R - 3.0)
    return c


def pin_hole(side: str) -> mf.Manifold:
    x = (1 if side == "L" else -1) * (JC_LEN / 2 - WAKE_FROM_TOP)
    return mf.Manifold.cylinder(RAIL_WALL + 2, PIN_D / 2).rotate((-90, 0, 0)).translate((x, -1, Z_RAIL))


def screw_holes() -> mf.Manifold:
    h = thread(BASE - 1, BASE + THREAD_LEN + 1.5, THREAD_FIT)
    h += cyl(0, 0, BASE - 1, BASE + 1.0, THREAD_R + THREAD_E + THREAD_FIT + 1.0, THREAD_R + THREAD_E - 0.5)
    return mf.Manifold.batch_boolean([h.translate((x, y, 0)) for x, y in SCREWS], mf.OpType.Add)


def shell(side: str) -> mf.Manifold:
    return exterior().trim_by_plane((0, 0, 1), BASE) - cavity(side) - pin_hole(side) - screw_holes()


def base(side: str) -> mf.Manifold:
    """The flat side: a slab the shell stands on, with a block that fills the
    pocket up to the Joy-Con's back and locates the two parts."""
    s = 1 if side == "L" else -1
    b = exterior().trim_by_plane((0, 0, -1), -BASE)
    b += prism(body_outline(FIT), BASE - 0.5, Z_BACK - BACK_GAP)
    trig = prism(body_outline(), SKIN, Z_BACK + 1) ^ box(X1 - TRIGGER_LEN, X1 + 1, 0, 100, 0, 50)
    b -= trig if s > 0 else trig.mirror((1, 0, 0))
    r, clear = HEAD_R + 0.3, THREAD_R + THREAD_E + 0.35
    hole = cyl(0, 0, -1, HEAD_RIM, r) + cyl(0, 0, HEAD_RIM - 0.001, HEAD_RIM + r - clear, r, clear) + cyl(0, 0, 0, 20, clear)
    for x, y in SCREWS:
        b -= hole.translate((x, y, 0))
    return b


def screw() -> mf.Manifold:
    """Head face at z = 0, coin slot across it."""
    crest, end = THREAD_R + THREAD_E, BASE + THREAD_LEN
    neck = HEAD_RIM + HEAD_R - crest
    t = thread(neck - 0.5, end)
    t ^= cyl(0, 0, 0, end - 1.5, crest + 1) + cyl(0, 0, end - 1.501, end, crest + 0.05, crest - 1.45)
    s = cyl(0, 0, 0, HEAD_RIM, HEAD_R) + cyl(0, 0, HEAD_RIM - 0.001, neck, HEAD_R, crest) + t
    return s - box(-20, 20, -SLOT_W / 2, SLOT_W / 2, -1, SLOT_D)


# --- Test pieces -------------------------------------------------------------
def test_screw_block() -> mf.Manifold:
    """The shell's threaded hole and lead-in three times over, looser each
    time (TEST_FITS); one, two or three dots on top tell them apart."""
    step, h = 17.0, THREAD_LEN + 1.0
    n = len(TEST_FITS)
    block = box(-step / 2 - 1, step * (n - 0.5) + 1, -9, 12, 0, h)
    for i, fit in enumerate(TEST_FITS):
        # Printed the way the shell is: mouth on the bed.
        hole = thread(-1, h + 1, fit)
        hole += cyl(0, 0, -1, 1.0, THREAD_R + THREAD_E + fit + 1.0, THREAD_R + THREAD_E - 0.5)
        block -= hole.translate((i * step, 0, 0))
        for k in range(i + 1):
            block -= cyl(i * step + (k - i / 2) * 3.0, 9.7, h - 1.0, h + 1, 1.0)
    return block


def test_outline(side: str) -> mf.Manifold:
    """A thin hat over the button face, open at the stick's full height: the
    Joy-Con must drop in, the stick must find its hole, and its top must end
    below the rim."""
    t = 2.8                 # 2 mm across the 45 degree slope
    o = mf.CrossSection(body_outline()).offset(2.4, mf.JoinType.Round)
    hat = o.extrude(6.0).translate((0, 0, Z_FACE - 5.0))
    hat += frustum(body_outline(1.0 - t), Z_FACE + 1.0 - 0.01, body_outline(STICK_ZONE - t), Z_STICK)
    hat += stick_hole(side, Z_FACE, Z_STICK, STICK_R + 1.6)
    return (hat - cavity(side)).trim_by_plane((0, 0, -1), -(Z_STICK - 0.01))


# --- Output ------------------------------------------------------------------
def on_bed(m):
    return m.translate((0, 0, -m.bounding_box()[2]))


def save(m: mf.Manifold, path: Path):
    assert m.status() == mf.Error.NoError and not m.is_empty(), path.name
    assert len(m.decompose()) == 1, f"{path.name} falls into {len(m.decompose())} pieces"
    mesh = m.to_mesh()
    v = np.asarray(mesh.vert_properties)[:, :3][np.asarray(mesh.tri_verts)]
    rec = np.zeros(len(v), dtype=[("n", "<3f4"), ("v", "<9f4"), ("a", "<u2")])
    rec["v"] = v.reshape(-1, 9)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\0" * 80 + np.uint32(len(v)).tobytes() + rec.tobytes())


def grams(m, density=1.2, infill=0.15, wall=1.2):
    v, skin = m.volume(), min(m.volume(), m.surface_area() * wall)
    return (skin + (v - skin) * infill) * density / 1000


def overhangs(m: mf.Manifold, limit=50.0) -> dict[float, float]:
    """Area (mm2) per height of faces that hang over by more than `limit`
    degrees from vertical, for a part as it lies on the bed."""
    mesh = on_bed(m).to_mesh()
    t = np.asarray(mesh.vert_properties)[:, :3][np.asarray(mesh.tri_verts)].astype(float)
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    area = np.linalg.norm(n, axis=1) / 2
    down = -n[:, 2] / np.maximum(2 * area, 1e-12)
    z = t[:, :, 2].mean(axis=1)
    hit = (down > np.sin(np.radians(limit))) & (z > 0.05)
    out: dict[float, float] = {}
    for h, a in zip(np.round(z[hit] * 2) / 2, area[hit]):
        out[h] = out.get(h, 0.0) + a
    return {float(h): round(float(a), 1) for h, a in sorted(out.items()) if a > 0.5}


def check(side: str, sh: mf.Manifold, b: mf.Manifold) -> dict[str, float]:
    outside = box(-150, 150, -50, 150, BASE, 80) - exterior(180, 40)   # coarse is plenty here, and min_gap is slow
    holes = screw_holes().trim_by_plane((0, 0, 1), BASE)
    cav = cavity(side).trim_by_plane((0, 0, 1), BASE)
    scr = screw().translate((*SCREWS[0], 0))
    return {
        "cavity to outside": cav.min_gap(outside, 20),
        "screw holes to outside": holes.min_gap(outside, 20),
        "screw holes to cavity": holes.min_gap(cav, 20),
        "screw overlap with shell": (scr ^ sh).volume(),
        "screw overlap with base": (scr ^ b).volume(),
        "base overlap with shell": (b ^ sh).volume(),
    }


def make_side(side: str) -> str:
    log = []
    sh, ba = shell(side), base(side)
    for name, part in ((f"shell-{side}", sh), (f"base-{side}", ba)):
        save(on_bed(part), OUT / "print" / f"{name}.stl")
        save(part, OUT / "preview" / f"{name}.stl")
        log.append(f"{name:14s} {part.volume() / 1000:6.1f} cm3 solid, ~{grams(part):4.0f} g")
    save(on_bed(test_outline(side)), OUT / "print" / f"test-outline-{side}.stl")
    for k, v in check(side, sh, ba).items():
        log.append(f"  {k}: {v:.2f}")
        if " to " in k:
            assert v >= MIN_WALL, f"{side}: {k} {v:.2f} < {MIN_WALL}"
        else:
            assert v < 1e-2, f"{side}: {k} {v:.3f}"
    return "\n".join(log)


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    scr, block = screw(), test_screw_block()
    save(scr, OUT / "print" / "screw.stl")
    save(scr, OUT / "preview" / "screw.stl")
    save(block, OUT / "print" / "test-screw-block.stl")
    with ProcessPoolExecutor(2) as pool:
        for log in pool.map(make_side, "LR"):
            print(log)
    for n, p in (("screw", scr), ("screw block", block), ("outline test", test_outline("L"))):
        print(f"{n:14s} ~{grams(p):4.1f} g")
    b = exterior().bounding_box()
    print(f"size {b[3] - b[0]:.1f} x {b[4] - b[1]:.1f} x {b[5] - b[2]:.1f} mm, seam at {BASE} mm")


if __name__ == "__main__":
    main()
