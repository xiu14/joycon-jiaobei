"""Parametric 3D-printable jiaobei (筊杯) that a Switch 1 Joy-Con is printed into.

One piece per Joy-Con, printed flat face down. The print pauses once the
walls reach the Joy-Con's back: drop the Joy-Con in button face down, lay the
filler plate on its back, resume, and the rounded back closes over it. No
seam, no lid. The flat side is the button-face side, which the app already
counts as "flat side up".

Charging: a Joy-Con direct-charging cable plug slides along the rail from
the Joy-Con's bottom end. A channel from the jiaobei's bottom tip lets that
plug in. Two pin holes in the straight side reach the rail buttons: one to
wake the Joy-Con, one for the sync button.

Coordinates (mm, left Joy-Con): x along the Joy-Con (top, where ZL is, at
+x), y across it (rail at y = 0, outer side at +y), z up; z = 0 is the
Joy-Con's button face. The flat side of the jiaobei is at z = Z_TOP; in the
printer it is z' = Z_TOP - z. The right shell is the left one mirrored in y.

Plug and button positions are estimates from product photos: measure the
real plug and adjust the PLUG_* / *_FROM_TOP values.

Run:  hardware/.venv/bin/python hardware/jiaobei_shell.py
Out:  hardware/out/print/*.stl   (print orientation, flat side on the bed)
      hardware/out/preview/*.stl (model coordinates, for preview.html)
"""

from __future__ import annotations

import math
from pathlib import Path

import cadquery as cq

# --- Joy-Con (public figures: 102 x 35.9 x 13.9 body, 28.4 from stick tip
# to the ZL/ZR bulge). How that 14.5 splits between stick and trigger is not
# published, so both zones are generous.
JC_LEN = 102.0
JC_WID = 35.9
JC_BODY = 13.9
JC_OUTER_R = 10.0      # outer corners; the pocket must not be rounder than the real part
JC_RAIL_R = 1.0
FIT = 0.3              # clearance per side around the body

STICK_ZONE = 11.6      # room above the button face (stick, buttons)
TOP_SKIN = 1.8         # flat side, under the stick zone
RIM_OVERLAP = 1.5      # the button face rests on this ledge around the stick zone
TRIGGER_ZONE = 5.4     # room behind the back for ZL / ZR (top end only)
TRIGGER_LEN = 28.0     # how far from the top end that room reaches
PLATE_CAP = 1.0        # filler plate thickness over the trigger
PLATE_GAP = 0.2        # plate top sits this far under the pause height
PLATE_FIT = 0.25
POCKET_CHAMFER = 4.0   # bottom edges of the cavity (and the plate), 45 deg
PLATE_CORNER_R = 5.0   # below the Joy-Con only the plate sits, so its rail-side corners can be round
UNDER_OUTER_R = 18.0   # ... and its outer corners rounder still, away from the curved back
FLOOR = 2.0            # printed over the plate after the pause

# --- Charging plug (estimated) and rail buttons (estimated)
PLUG_W = 12.0          # across the rail (along z)
PLUG_T = 8.0           # how far it sticks out beyond the rail
PLUG_LEN = 28.0        # how much of the rail it covers, from the bottom end
PLUG_FIT = 0.4
RIB = 0.6              # break-away rib that lets the channel roof bridge; snap off at the pause
PIN_D = 2.0
PORT_X = -(JC_LEN / 2 + FIT + 0.5)  # the side port starts just past the Joy-Con's bottom end ...
SIDE_SLOT = 16.0       # ... and is this long (the plug goes in sideways here, then slides along the rail)
WAKE_FROM_TOP = 22.0   # SL/SR button nearest the top
SYNC_FROM_TOP = 53.0

# --- Outline
RAIL_WALL = PLUG_T + PLUG_FIT + 2.4
HALF_A = 74.0          # half length
HALF_B = 64.0          # height from the straight side
TIP_R = 26.0           # rounding of the tips (must exceed DOME_IN); fuller ends keep the Joy-Con corners covered
DOME_IN = 12.0         # how far the back curves in by the bottom
STRAIGHT_ROUND = 4.0   # the straight side only starts curving in this far down the back
HORN_TIP_X = 86.0      # pointed tips along the straight side (<= HALF_A: plain round ends)
HORN_FLANK_R = 0.0     # the edge from each tip up to the round end curves in with this radius (0: straight)
PLAN_STYLE = "horned"  # "horned": round ends plus straight-edged tips; "segment": outer edge bulges right out to the tips
SEG_END_R = 70.0       # segment style: radius of each end ...
SEG_U = 44.0           # ... centred this far from the middle ...
SEG_TIP_DEG = 62.0     # ... meeting the straight side at this angle

MIN_WALL = 1.8
HERE = Path(__file__).resolve().parent
OUT = HERE / "out"

POCKET_X = JC_LEN / 2 + FIT
POCKET_Y0 = -FIT
POCKET_Y1 = JC_WID + FIT
POCKET_Z = -(JC_BODY + FIT)                    # Joy-Con back
Z_PAUSE = POCKET_Z - TRIGGER_ZONE - PLATE_CAP  # cavity bottom = pause height
Z_BOT = Z_PAUSE - FLOOR
Z_TOP = STICK_ZONE + TOP_SKIN
Y_IN = POCKET_Y0 - RAIL_WALL
RAIL_Z = -JC_BODY / 2
PAUSE_HEIGHT = Z_TOP - Z_PAUSE                 # in the printer


def plan_wire(y_in: float = Y_IN, half_b: float = HALF_B) -> cq.Wire:
    """Half-moon outline from tangent arcs and one line, so inward offsets
    stay arcs: a straight side, rounded tips (TIP_R) and one big arc over
    the top. Full tips keep the Joy-Con's corners well inside the curved back."""
    u, v = HALF_A - TIP_R, half_b - TIP_R
    big_r = (u * u + v * v - TIP_R * TIP_R) / (2 * (v - TIP_R))
    cy = half_b - big_r
    dx, dy = u, TIP_R - cy
    n = math.hypot(dx, dy)
    tx, ty = u + TIP_R * dx / n, TIP_R + TIP_R * dy / n
    a_mid = (math.atan2(dy, dx) - math.pi / 2) / 2
    mx, my = u + TIP_R * math.cos(a_mid), TIP_R + TIP_R * math.sin(a_mid)
    y = y_in
    return (
        cq.Workplane("XY")
        .moveTo(-u, y)
        .lineTo(u, y)
        .threePointArc((mx, y + my), (tx, y + ty))
        .threePointArc((0, y + half_b), (-tx, y + ty))
        .threePointArc((-mx, y + my), (-u, y))
        .close()
        .wires()
        .val()
    )


def segment_wire(y_in: float, half_b: float) -> cq.Wire:
    """Pointed tips with the outer edge bulging all the way out to them, like
    a slice off a disc: each end is a circle of radius SEG_END_R whose centre
    sits below the straight side, so it cuts the straight side at
    SEG_TIP_DEG; one big arc over the top joins the two ends tangentially."""
    r, u = SEG_END_R, SEG_U
    k = -r * math.cos(math.radians(SEG_TIP_DEG))     # end-circle centre, relative to the straight side
    xt = u + math.sqrt(r * r - k * k)                  # tip
    v = half_b
    cyb = ((v - r) ** 2 - u * u - k * k) / (2 * ((v - r) - k))
    n = math.hypot(u, k - cyb)
    ex, ey = u + r * u / n, k + r * (k - cyb) / n      # where the big arc joins the end circle
    at, a2 = math.atan2(-k, xt - u), math.atan2(ey - k, ex - u)
    assert at < a2, "end circle must reach the big arc above the tip"
    am = (at + a2) / 2
    mx, my = u + r * math.cos(am), k + r * math.sin(am)
    y = y_in
    return (
        cq.Workplane("XY")
        .moveTo(-xt, y)
        .lineTo(xt, y)
        .threePointArc((mx, y + my), (ex, y + ey))
        .threePointArc((0, y + half_b), (-ex, y + ey))
        .threePointArc((-mx, y + my), (-xt, y))
        .close()
        .wires()
        .val()
    )


def outline_wire(y_in: float, half_b: float) -> cq.Wire:
    if PLAN_STYLE == "segment":
        return segment_wire(y_in, half_b)
    return horned_wire(y_in, half_b)


def horned_wire(y_in: float, half_b: float) -> cq.Wire:
    """The half moon with pointed tips: the straight side runs on out to
    +-HORN_TIP_X, and from each tip a straight edge rises tangent onto the
    round end, which then joins the big arc. Only the tips are corners, so
    inward offsets keep the same edges."""
    if HORN_TIP_X <= HALF_A:
        return plan_wire(y_in, half_b)
    u, r = HALF_A - TIP_R, TIP_R
    v = half_b - r
    big_r = (u * u + v * v - r * r) / (2 * (v - r))
    cy = half_b - big_r
    a2 = math.atan2(r - cy, u)                     # where the big arc meets the round end
    if HORN_FLANK_R > 0:
        # Concave flank: a circle of radius HORN_FLANK_R through the tip,
        # touching the round end from outside.
        rf = HORN_FLANK_R
        px, py, cx0, cy0 = HORN_TIP_X, 0.0, u, r
        dd = math.hypot(cx0 - px, cy0 - py)
        # centre F: |F - P| = rf and |F - C| = rf + r; take the one up and to the right
        a = (rf * rf - (rf + r) ** 2 + dd * dd) / (2 * dd)
        h = math.sqrt(max(rf * rf - a * a, 0.0))
        bx, by = px + a * (cx0 - px) / dd, py + a * (cy0 - py) / dd
        cands = [(bx + h * (cy0 - py) / dd, by - h * (cx0 - px) / dd), (bx - h * (cy0 - py) / dd, by + h * (cx0 - px) / dd)]
        fx, fy = max(cands, key=lambda c: c[1])
        tx, ty = cx0 + r * (fx - cx0) / (rf + r), cy0 + r * (fy - cy0) / (rf + r)
        ap, at_f = math.atan2(py - fy, px - fx), math.atan2(ty - fy, tx - fx)
        am_f = (ap + at_f) / 2
        flank_mid = (fx + rf * math.cos(am_f), fy + rf * math.sin(am_f))
    else:
        dx, dy = u - HORN_TIP_X, r                 # tip -> centre of the round end
        d = math.hypot(dx, dy)
        a1 = math.atan2(dy, dx) - math.asin(r / d)  # upper tangent from the tip
        length = math.sqrt(d * d - r * r)
        tx, ty = HORN_TIP_X + length * math.cos(a1), length * math.sin(a1)
        flank_mid = None
    at = math.atan2(ty - r, tx - u)
    assert at < a2, "tip tangent must land below where the big arc joins"
    am = (at + a2) / 2
    mx, my = u + r * math.cos(am), r + r * math.sin(am)
    ex, ey = u + r * math.cos(a2), r + r * math.sin(a2)
    y = y_in
    wp = cq.Workplane("XY").moveTo(-HORN_TIP_X, y).lineTo(HORN_TIP_X, y)
    wp = wp.threePointArc((flank_mid[0], y + flank_mid[1]), (tx, y + ty)) if flank_mid else wp.lineTo(tx, y + ty)
    wp = (wp.threePointArc((mx, y + my), (ex, y + ey))
          .threePointArc((0, y + half_b), (-ex, y + ey))
          .threePointArc((-mx, y + my), (-tx, y + ty)))
    wp = wp.threePointArc((-flank_mid[0], y + flank_mid[1]), (-HORN_TIP_X, y)) if flank_mid else wp.close()
    return wp.close().wires().val() if flank_mid else wp.wires().val()


def pocket_wire(inset: float = 0.0, rail_r: float = JC_RAIL_R, outer_r: float = JC_OUTER_R) -> cq.Wire:
    """Joy-Con outline: square-ish on the rail side, rounded outer corners."""
    x0, x1, y0, y1 = -POCKET_X, POCKET_X, POCKET_Y0, POCKET_Y1
    rr, ro = rail_r, outer_r
    w = (
        cq.Workplane("XY")
        .moveTo(x0 + rr, y0)
        .lineTo(x1 - rr, y0)
        .radiusArc((x1, y0 + rr), -rr)
        .lineTo(x1, y1 - ro)
        .radiusArc((x1 - ro, y1), -ro)
        .lineTo(x0 + ro, y1)
        .radiusArc((x0, y1 - ro), -ro)
        .lineTo(x0, y0 + rr)
        .radiusArc((x0 + rr, y0), -rr)
        .close()
        .wires()
        .val()
    )
    return w.offset2D(-inset, "arc")[0] if inset else w


def prism(wire: cq.Wire, z0: float, z1: float) -> cq.Solid:
    face = cq.Face.makeFromWires(wire)
    return cq.Solid.extrudeLinear(face.translate((0, 0, z0)), cq.Vector(0, 0, z1 - z0))


def box(x0, x1, y0, y1, z0, z1) -> cq.Solid:
    return cq.Solid.makeBox(x1 - x0, y1 - y0, z1 - z0, cq.Vector(x0, y0, z0))


def edges_where(shape: cq.Shape, pred) -> list[cq.Edge]:
    return [e for e in shape.Edges() if pred(e.Center())]


def exterior() -> cq.Shape:
    """Flat side on top, back curving in like a quarter ellipse. Lofted from
    a half moon whose straight side lies STRAIGHT_ROUND further out, then cut
    flat, so the straight side stays upright down past the Joy-Con and only
    rounds off near the bottom."""
    plan = outline_wire(Y_IN - STRAIGHT_ROUND, HALF_B + STRAIGHT_ROUND)
    depth = Z_TOP - Z_BOT
    sections = []
    n = 10
    for i in range(n + 1):
        t = math.pi / 2 * i / n
        z = Z_TOP - depth * math.sin(t)
        inset = DOME_IN * (1 - math.cos(t))
        w = plan.offset2D(-inset, "arc")[0] if inset > 1e-6 else plan
        sections.append(w.translate((0, 0, z)))
    solid = cq.Solid.makeLoft(sections, ruled=False)
    cut = box(-200, 200, Y_IN, 200, -100, 100)
    return solid.intersect(cut).clean()


def cavity() -> cq.Shape:
    """Joy-Con pocket (down to the pause height) plus the stick zone."""
    pocket = prism(pocket_wire(), POCKET_Z, 0.01)
    under = prism(pocket_wire(rail_r=PLATE_CORNER_R, outer_r=UNDER_OUTER_R), Z_PAUSE, POCKET_Z + 0.01)
    under = under.chamfer(POCKET_CHAMFER, None, edges_where(under, lambda c: abs(c.z - Z_PAUSE) < 1e-3))
    stick = prism(pocket_wire(RIM_OVERLAP), -0.01, STICK_ZONE)
    return pocket.fuse(under).fuse(stick).clean()


def channel() -> cq.Shape:
    """Plug channel along the rail from the bottom end. Just past the
    Joy-Con it opens sideways through the straight side (a SIDE_SLOT-long
    port at the root of the tip): put the plug in there, then push it along
    the rail. The tip beyond stays solid."""
    half = PLUG_W / 2 + PLUG_FIT
    x0 = PORT_X - SIDE_SLOT
    tunnel = box(x0, -POCKET_X + PLUG_LEN + PLUG_FIT,
                 POCKET_Y0 - PLUG_T - PLUG_FIT, POCKET_Y0 + 0.01,
                 RAIL_Z - half, RAIL_Z + half)
    port = box(x0, PORT_X, Y_IN - 5, POCKET_Y0 + 0.01, RAIL_Z - half, RAIL_Z + half)
    return tunnel.fuse(port).clean()


def rib() -> cq.Shape:
    half = PLUG_W / 2 + PLUG_FIT
    return box(-POCKET_X, -POCKET_X + PLUG_LEN + PLUG_FIT, POCKET_Y0 - RIB, POCKET_Y0,
               RAIL_Z - half, RAIL_Z + half)


def pins() -> cq.Shape:
    out = None
    for from_top in (WAKE_FROM_TOP, SYNC_FROM_TOP):
        c = cq.Solid.makeCylinder(PIN_D / 2, RAIL_WALL + 2, cq.Vector(POCKET_X - from_top, Y_IN - 1, RAIL_Z),
                                  cq.Vector(0, 1, 0))
        out = c if out is None else out.fuse(c)
    return out


def plate() -> cq.Shape:
    """Filler plate laid on the Joy-Con's back at the pause, so the print
    resumes on a flat surface instead of bridging over the Joy-Con."""
    z0 = Z_PAUSE + PLATE_GAP
    p = prism(pocket_wire(PLATE_FIT, PLATE_CORNER_R, UNDER_OUTER_R), z0, POCKET_Z)
    p = p.chamfer(POCKET_CHAMFER, None, edges_where(p, lambda c: abs(c.z - z0) < 1e-3))
    trig = box(POCKET_X - TRIGGER_LEN, POCKET_X + 1, -50, 100, POCKET_Z - TRIGGER_ZONE, POCKET_Z + 1)
    return p.cut(trig).clean()


def build() -> dict[str, cq.Shape]:
    shell = exterior().cut(cavity()).cut(channel()).cut(pins()).fuse(rib()).clean()
    return {"shell": shell, "plate": plate()}


def joycon_proxy() -> cq.Shape:
    """Rough left Joy-Con for previews only (stick near the top, ZL bulge on the back)."""
    body = prism(pocket_wire(FIT), -JC_BODY, 0)
    stem = cq.Solid.makeCylinder(4, 8, cq.Vector(18, 18, 0))
    cap = cq.Solid.makeCylinder(7.5, 2.5, cq.Vector(18, 18, 8))
    trig = prism(pocket_wire(FIT + 3), -JC_BODY - 4.5, -JC_BODY + 0.1).intersect(
        box(JC_LEN / 2 - 20, 100, -50, 100, -50, 50))
    return body.fuse(stem).fuse(cap).fuse(trig).clean()


def to_print(shape: cq.Shape) -> cq.Shape:
    """Flat side down on the bed."""
    s = shape.rotate((0, 0, 0), (1, 0, 0), 180)
    return s.translate((0, 0, -s.BoundingBox().zmin))


def on_bed(shape: cq.Shape) -> cq.Shape:
    return shape.translate((0, 0, -shape.BoundingBox().zmin))


def mirror_r(shape: cq.Shape) -> cq.Shape:
    return shape.mirror("XZ")


def min_wall() -> float:
    ext = cq.Compound.makeCompound(
        [f for f in exterior().Faces() if not (abs(f.Center().y - Y_IN) < 1e-3 and abs(f.normalAt().y) > 0.99)])
    cav = cq.Compound.makeCompound(cavity().Faces())
    straight = cq.Compound.makeCompound(
        [f for f in exterior().Faces() if abs(f.Center().y - Y_IN) < 1e-3 and abs(f.normalAt().y) > 0.99])
    # The channel deliberately opens at the tip; check the part along the Joy-Con.
    chan = cq.Compound.makeCompound(channel().intersect(box(PORT_X, 0, -50, 50, -50, 50)).Faces())
    return min(ext.distance(cav), ext.distance(chan), straight.distance(cav))


def export(shape: cq.Shape, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    assert shape.isValid(), f"{path.name} is not a valid solid"
    cq.exporters.export(shape, str(path), tolerance=0.05, angularTolerance=0.1)


def main():
    parts = build()
    shell, pl = parts["shell"], parts["plate"]

    export(shell, OUT / "preview" / "shell.stl")
    export(pl, OUT / "preview" / "plate.stl")
    export(joycon_proxy(), OUT / "preview" / "joycon.stl")

    export(to_print(shell), OUT / "print" / "shell-L.stl")
    export(to_print(mirror_r(shell)), OUT / "print" / "shell-R.stl")
    export(on_bed(pl), OUT / "print" / "plate-L.stl")
    export(on_bed(mirror_r(pl)), OUT / "print" / "plate-R.stl")

    # Fit tests: a thin ring at the face ledge (does the outline fit?) and
    # the bottom end up to the pause height (does the plug reach the rail?).
    ring = shell.intersect(box(-200, 200, -200, 200, -3, 1.5))
    export(on_bed(to_print(ring)), OUT / "print" / "test-outline-L.stl")
    end = shell.intersect(box(-200, -POCKET_X + PLUG_LEN + 12, -200, 200, Z_PAUSE, 100))
    export(to_print(end), OUT / "print" / "test-plug-L.stl")

    bb = shell.BoundingBox()
    print(f"size {bb.xlen:.1f} x {bb.ylen:.1f} x {bb.zlen:.1f} mm")
    print(f"pause at {PAUSE_HEIGHT:.2f} mm (print height), plate top {PAUSE_HEIGHT - PLATE_GAP:.2f}")
    for name, s in (("shell", shell), ("plate", pl), ("outline test", ring), ("plug test", end)):
        v, a = s.Volume(), s.Area()
        skin = min(v, a * 1.2)
        g = (skin + (v - skin) * 0.15) * 1.2 / 1000
        print(f"{name:12s} solid {v / 1000:5.1f} cm3, ~{g:4.0f} g wood PLA (1.2 mm walls, 15% infill)")
    wall = min_wall()
    print(f"thinnest wall: {wall:.2f} mm")
    assert wall >= MIN_WALL - 1e-6, f"wall {wall:.2f} < {MIN_WALL}"


if __name__ == "__main__":
    main()
