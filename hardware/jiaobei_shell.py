"""Parametric 3D-printable jiaobei (筊杯) shell for one Switch 1 Joy-Con.

The Joy-Con lies button face up in a half-moon base with a rounded back; a
flat lid snaps on top and covers the stick, so the shell lands like a real
jiaobei: the lid is the flat side, the base is the convex side. The app
already treats "button face up" as "flat side up".

The shell is symmetric front to back, so the same two files fit the left
and the right Joy-Con (turn the right one around). Print two sets.

Coordinates (mm): x along the Joy-Con, y across it (rail side at y = 0,
outer side at +y), z up; z = 0 is the Joy-Con's button face, which is also
where the lid meets the base.

Run:  hardware/.venv/bin/python hardware/jiaobei_shell.py
Out:  hardware/out/{base,lid,fit-frame,joycon-proxy}.stl
"""

from __future__ import annotations

import math
from pathlib import Path

import cadquery as cq

# --- Joy-Con (public figures: 102 x 35.9 x 13.9 body, 28.4 from stick tip
# to the ZL/ZR bulge). How that 14.5 splits between stick and trigger is
# not published, so both zones below are generous.
JC_LEN = 102.0
JC_WID = 35.9
JC_BODY = 13.9
JC_OUTER_R = 10.0      # outer corners; the pocket must not be rounder than the real part
JC_RAIL_R = 1.0
JC_BACK_EDGE_R = 4.0   # rounding of the pocket's back edges (not on the rail side)

FIT = 0.3              # clearance per side around the body
STICK_ZONE = 11.5      # room above the button face (stick, buttons)
TRIGGER_ZONE = 5.5     # extra depth at both ends of the back for ZL/ZR
TRIGGER_LEN = 28.0     # how far from each end that extra depth reaches
TRIGGER_CORNER_R = 16.0  # the relief stays out of the very corner, where the back curves in

# --- Shell
RAIL_WALL = 6.5        # straight (rail) side; thick because the back also curves in here
FLOOR = 1.8            # under the deepest part of the pocket
LID_TOP = 1.8          # above the stick zone
RIM_OVERLAP = 1.5      # how far the lid's underside overlaps the button face edge
HALF_A = 74.0          # half-moon outline: half length
HALF_B = 61.0          # half-moon outline: height from the straight side
TIP_R = 10.0           # rounding of the two tips of the half moon
DOME_START = 6.0       # back stays vertical for this far below z = 0
DOME_INSET = 6.0       # how far the back curves in by the bottom (<= 45 deg overhang)
SKIRT = 1.6            # lid skirt that wraps over the base's top
SKIRT_H = 4.0
SNAP = 0.35            # snap bead on the base / groove in the skirt
SNAP_Z = (-2.6, -1.6)
SKIRT_FIT = 0.1
WINDOW_X = 38.0        # half length of the window over the rail (sync button, LEDs)
WINDOW_Z = (-11.5, -5.5)
LID_EDGE_R = 2.0

MIN_WALL = 1.6
OUT = Path(__file__).resolve().parent / "out"

POCKET_X = JC_LEN / 2 + FIT
POCKET_Y0 = -FIT
POCKET_Y1 = JC_WID + FIT
POCKET_Z = -(JC_BODY + FIT)
RELIEF_Z = POCKET_Z - TRIGGER_ZONE
Z_BOT = RELIEF_Z - FLOOR
Z_TOP = STICK_ZONE + LID_TOP
Y_IN = POCKET_Y0 - RAIL_WALL


def plan_wire() -> cq.Wire:
    """Half-moon outline built only from tangent arcs and a line, so inward
    offsets stay arcs: a straight side, rounded tips (radius TIP_R) and one
    big arc over the top. HALF_A is the half length, HALF_B the height."""
    u, v = HALF_A - TIP_R, HALF_B - TIP_R
    big_r = (u * u + v * v - TIP_R * TIP_R) / (2 * (v - TIP_R))
    cy = HALF_B - big_r                      # centre of the big arc (relative to Y_IN)
    dx, dy = u, TIP_R - cy
    n = math.hypot(dx, dy)
    tx, ty = u + TIP_R * dx / n, TIP_R + TIP_R * dy / n   # tangent point, right tip
    a_mid = (math.atan2(dy, dx) - math.pi / 2) / 2
    mx, my = u + TIP_R * math.cos(a_mid), TIP_R + TIP_R * math.sin(a_mid)
    y = Y_IN
    return (
        cq.Workplane("XY")
        .moveTo(-u, y)
        .lineTo(u, y)
        .threePointArc((mx, y + my), (tx, y + ty))
        .threePointArc((0, y + HALF_B), (-tx, y + ty))
        .threePointArc((-mx, y + my), (-u, y))
        .close()
        .wires()
        .val()
    )


def pocket_wire(inset: float = 0.0, outer_r: float = JC_OUTER_R) -> cq.Wire:
    """Joy-Con outline: square-ish on the rail side, rounded outer corners."""
    x0, x1, y0, y1 = -POCKET_X, POCKET_X, POCKET_Y0, POCKET_Y1
    rr, ro = JC_RAIL_R, outer_r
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


def ring(outer: cq.Wire, inner: cq.Wire, z0: float, z1: float) -> cq.Shape:
    return prism(outer, z0, z1).cut(prism(inner, z0 - 0.01, z1 + 0.01))


def offset(wire: cq.Wire, d: float) -> cq.Wire:
    return wire.offset2D(d, "arc")[0]


def dome_inset(depth: float, total: float) -> float:
    """Circular arc from vertical, sized to curve in DOME_INSET over `total`."""
    theta = 2 * math.atan2(DOME_INSET, total)
    assert math.degrees(theta) <= 45.0, "back would overhang more than 45 degrees"
    r = total / math.sin(theta)
    return r * (1 - math.cos(math.asin(min(depth / r, 1.0))))


def exterior() -> cq.Shape:
    plan = plan_wire()
    upper = prism(plan, -DOME_START, 0)
    total = -DOME_START - Z_BOT
    sections = []
    for i in range(9):
        depth = total * i / 8
        z = -DOME_START - depth
        w = offset(plan, -dome_inset(depth, total)) if depth else plan
        sections.append(w.translate((0, 0, z)))
    lower = cq.Solid.makeLoft(sections, ruled=False)
    return upper.fuse(lower).clean()


def edges_where(shape: cq.Shape, pred) -> list[cq.Edge]:
    return [e for e in shape.Edges() if pred(e.Center())]


def pocket_tool() -> cq.Shape:
    main = prism(pocket_wire(), POCKET_Z, 0.5)
    bottom = edges_where(main, lambda c: abs(c.z - POCKET_Z) < 1e-3 and c.y > POCKET_Y0 + 0.5)
    main = main.fillet(JC_BACK_EDGE_R, bottom)
    ends = prism(pocket_wire(outer_r=TRIGGER_CORNER_R), RELIEF_Z, POCKET_Z + 1)
    for sign in (1, -1):
        x0 = POCKET_X - TRIGGER_LEN if sign > 0 else -POCKET_X - 10
        box = cq.Solid.makeBox(TRIGGER_LEN + 10, 100, 100, cq.Vector(x0, -50, -50))
        end = ends.intersect(box)
        bottom = edges_where(end, lambda c: abs(c.z - RELIEF_Z) < 1e-3 and c.y > POCKET_Y0 + 0.5)
        end = end.fillet(JC_BACK_EDGE_R, bottom)
        main = main.fuse(end)
    return main.clean()


def build():
    plan = plan_wire()
    ext = exterior()

    rebate = offset(plan, -(SKIRT + SKIRT_FIT))
    base = ext.cut(pocket_tool())
    base = base.cut(ring(plan, rebate, -SKIRT_H, 0.5))
    base = base.fuse(ring(offset(rebate, SNAP), rebate, *SNAP_Z)).clean()
    window = cq.Solid.makeBox(2 * WINDOW_X, RAIL_WALL + 2, WINDOW_Z[1] - WINDOW_Z[0],
                              cq.Vector(-WINDOW_X, Y_IN - 1, WINDOW_Z[0]))
    window = window.fillet(1.5, edges_where(window, lambda c: abs(c.y - (Y_IN - 1 + (RAIL_WALL + 2) / 2)) < 1e-3))
    base = base.cut(window).clean()

    lid = prism(plan, 0, Z_TOP)
    lid = lid.fillet(LID_EDGE_R, edges_where(lid, lambda c: abs(c.z - Z_TOP) < 1e-3))
    skirt_in = offset(plan, -SKIRT)
    lid = lid.fuse(ring(plan, skirt_in, -SKIRT_H, 0.01))
    lid = lid.cut(prism(pocket_wire(RIM_OVERLAP), 0, STICK_ZONE))
    lid = lid.cut(ring(offset(skirt_in, SNAP + SKIRT_FIT), skirt_in, SNAP_Z[0] - 0.1, SNAP_Z[1] + 0.1)).clean()

    frame = base.intersect(cq.Solid.makeBox(400, 400, 6, cq.Vector(-200, -200, -5.5)))

    return {"base": base, "lid": lid, "fit-frame": frame}


def joycon_proxy() -> cq.Shape:
    """Rough Joy-Con stand-in for previews only."""
    body = prism(pocket_wire(FIT), -JC_BODY, 0)
    stick = cq.Solid.makeCylinder(7.5, 10, cq.Vector(0, 18, 0))
    stem = cq.Solid.makeCylinder(4, 10, cq.Vector(0, 18, 0))
    trig = prism(pocket_wire(FIT + 3), -JC_BODY - 4.5, -JC_BODY + 0.1).intersect(
        cq.Solid.makeBox(20, 100, 100, cq.Vector(JC_LEN / 2 - 20, -50, -50)))
    return body.fuse(stem.intersect(cq.Solid.makeBox(100, 100, 8, cq.Vector(-50, -32, 0)))).fuse(
        stick.translate((0, 0, 8)).intersect(cq.Solid.makeBox(100, 100, 2.5, cq.Vector(-50, -32, 8)))).fuse(trig)


def min_wall(base: cq.Shape) -> float:
    """Smallest distance between the outside and the pocket (the window is a deliberate hole)."""
    ext_faces = cq.Compound.makeCompound([f for f in exterior().Faces() if abs(f.Center().z) > 1e-3])
    tool = pocket_tool()
    pocket_faces = cq.Compound.makeCompound(tool.Faces())
    return ext_faces.distance(pocket_faces)


def main():
    OUT.mkdir(exist_ok=True)
    parts = build()
    for name, shape in parts.items():
        assert shape.isValid(), f"{name} is not a valid solid"
        cq.exporters.export(shape, str(OUT / f"{name}.stl"), tolerance=0.05, angularTolerance=0.1)
    cq.exporters.export(joycon_proxy(), str(OUT / "joycon-proxy.stl"), tolerance=0.1)

    wall = min_wall(parts["base"])
    bb = parts["base"].fuse(parts["lid"]).BoundingBox()
    print(f"size {bb.xlen:.1f} x {bb.ylen:.1f} x {bb.zlen:.1f} mm (assembled)")
    for name, shape in parts.items():
        v = shape.Volume() / 1000
        print(f"{name:10s} {v:6.1f} cm3  solid TPU {v * 1.21:5.1f} g")
    print(f"thinnest base wall around the pocket: {wall:.2f} mm")
    assert wall >= MIN_WALL - 1e-6, f"wall {wall:.2f} < {MIN_WALL}"


if __name__ == "__main__":
    main()
