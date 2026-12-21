"""Draw 2D cross sections of the shell (looking along the Joy-Con) as SVG.

Run:  hardware/.venv/bin/python hardware/section_svg.py
Out:  hardware/out/section.svg
"""

from __future__ import annotations

import cadquery as cq
from OCP.BRepTools import BRepTools_WireExplorer
from OCP.TopAbs import TopAbs_REVERSED

import jiaobei_shell as J

SCALE = 8.0  # px per mm
CUTS = [(-40.0, "靠底端：插头槽"), (0.0, "中间：针孔附近"), (40.0, "靠顶端：扳机让位")]
COLORS = {"shell": "#a8743f", "plate": "#d8b27a", "joycon": "#2b8fd6"}


def section_faces(shape: cq.Shape, x: float) -> list[cq.Face]:
    slab = cq.Solid.makeBox(0.02, 400, 400, cq.Vector(x - 0.01, -200, -200))
    cut = shape.intersect(slab)
    return [f for f in cut.Faces() if abs(f.normalAt().x) > 0.99 and abs(f.Center().x - (x - 0.01)) < 1e-3]


def wire_path(w: cq.Wire, ox: float, oy: float) -> str:
    pts = []
    ex = BRepTools_WireExplorer(w.wrapped)
    while ex.More():
        e = cq.Edge(ex.Current())
        n = max(2, int(e.Length() / 0.4))
        seg = [e.positionAt(i / n) for i in range(n + 1)]
        if ex.Current().Orientation() == TopAbs_REVERSED:
            seg.reverse()
        pts += seg[:-1]
        ex.Next()
    d = " ".join(f"{'M' if i == 0 else 'L'}{ox + p.y * SCALE:.1f},{oy - p.z * SCALE:.1f}" for i, p in enumerate(pts))
    return d + " Z"


def main():
    parts = J.build()
    shapes = {"shell": parts["shell"], "plate": parts["plate"], "joycon": J.joycon_proxy()}
    panel_w = 82 * SCALE
    w, h = int(panel_w * len(CUTS) + 40), int(66 * SCALE)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" font-family="sans-serif">',
           f'<rect width="{w}" height="{h}" fill="#f3efe8"/>']
    for i, (x, title) in enumerate(CUTS):
        ox, oy = 20 + i * panel_w + 14 * SCALE, 24 * SCALE
        out.append(f'<text x="{20 + i * panel_w}" y="28" font-size="20" fill="#3b2f2a">{title}</text>')
        for name, shape in shapes.items():
            for f in section_faces(shape, x):
                d = " ".join(wire_path(wr, ox, oy) for wr in [f.outerWire(), *f.innerWires()])
                op = "0.55" if name == "joycon" else "1"
                out.append(f'<path d="{d}" fill="{COLORS[name]}" fill-opacity="{op}" fill-rule="evenodd" stroke="#3b2f2a" stroke-width="0.8"/>')
        # 10 mm scale bar
        sy = oy + 31 * SCALE
        out.append(f'<line x1="{ox}" y1="{sy}" x2="{ox + 10 * SCALE}" y2="{sy}" stroke="#3b2f2a" stroke-width="3"/>')
        out.append(f'<text x="{ox + 10 * SCALE + 8}" y="{sy + 6}" font-size="16" fill="#3b2f2a">10 mm</text>')
        out.append(f'<text x="{ox - 13 * SCALE}" y="{oy - 15 * SCALE}" font-size="14" fill="#6b5d55">滑轨侧</text>')
        out.append(f'<text x="{ox + 50 * SCALE}" y="{oy - 15 * SCALE}" font-size="14" fill="#6b5d55">外侧</text>')
        out.append(f'<text x="{ox + 18 * SCALE}" y="{oy - 15 * SCALE}" font-size="14" fill="#6b5d55">↑ 平面</text>')
    legend = [("筊杯（木质 PLA）", "shell"), ("垫板（暂停时放）", "plate"), ("Joy-Con（示意）", "joycon")]
    for k, (label, key) in enumerate(legend):
        lx = 20 + k * 240
        out.append(f'<rect x="{lx}" y="{h - 34}" width="18" height="18" fill="{COLORS[key]}"/>')
        out.append(f'<text x="{lx + 26}" y="{h - 19}" font-size="16" fill="#3b2f2a">{label}</text>')
    out.append("</svg>")
    (J.OUT / "section.svg").write_text("\n".join(out), encoding="utf-8")
    print("wrote", J.OUT / "section.svg")


if __name__ == "__main__":
    main()
