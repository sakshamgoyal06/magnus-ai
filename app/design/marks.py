"""Draws the hand-made marks: one block-print stamp per pillar, plus Magnus's own mark.

    pip install shapely && python3 marks.py > marks.json

Every stamp follows the same rules so the four read as one set: a single solid shape on a 256 grid,
detail only as cuts through it (the way a wooden block is carved), and one cut width.
"""
import json

from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import unary_union

CUT = 13  # carved line width; still 1px on a 20px icon


def cubic(p0, p1, p2, p3, n=28):
    return [tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d
                  for a, b, c, d in zip(p0, p1, p2, p3)) for t in (i / n for i in range(n + 1))]


def line(points, w=CUT):
    return LineString(points).buffer(w / 2, cap_style="round")


def soften(shape, r):
    """Round the corners a little, like a worn block."""
    return shape.buffer(-r).buffer(2 * r).buffer(-r)


def leaf():
    # Neem: a long leaf that curves to one side, with a midrib and slanted veins.
    tip, base = (214, 30), (60, 206)
    blade = Polygon(cubic(base, (22, 118), (92, 30), tip) + cubic(tip, (232, 132), (156, 226), base))
    rib = cubic((78, 186), (102, 152), (134, 108), (176, 74))
    cuts = [line(rib)]
    for a, b in (((103, 153), (92, 112)), ((103, 153), (146, 158)), ((134, 116), (128, 78)), ((134, 116), (178, 118))):
        cuts.append(line([a, b]))
    stem = line([(66, 198), (34, 232)], 20)
    return unary_union([soften(blade, 5).difference(unary_union(cuts)), stem])


def coin():
    # A coin with the rupee sign cut through it.
    disc = Point(128, 128).buffer(104, 48)
    rupee = [line([(88, 78), (172, 78)], 17), line([(88, 110), (172, 110)], 17),
             line([(90, 78), (112, 78)] + cubic((112, 78), (158, 80), (158, 142), (112, 142)) + [(92, 142), (146, 192)], 17)]
    return disc.difference(unary_union(rupee))


def flame_shape():
    return Polygon(cubic((128, 18), (134, 52), (170, 74), (164, 112)) + cubic((164, 112), (158, 144), (98, 144), (92, 112))
                   + cubic((92, 112), (88, 82), (122, 62), (128, 18)))


def diya():
    # An oil lamp: the light you read by.
    bowl = Polygon(cubic((20, 150), (74, 174), (182, 174), (236, 150)) + cubic((236, 150), (226, 206), (176, 232), (128, 232))
                   + cubic((128, 232), (80, 232), (30, 206), (20, 150)))
    core = Polygon(cubic((128, 78), (134, 92), (145, 100), (143, 113)) + cubic((143, 113), (140, 126), (116, 126), (113, 113))
                   + cubic((113, 113), (112, 100), (124, 92), (128, 78)))
    return unary_union([soften(bowl, 5), flame_shape().difference(core)])


def kite():
    # A patang: diamond, its two bamboo sticks as cuts, and the paper tail.
    body = Polygon([(128, 16), (226, 114), (128, 204), (30, 114)])
    bow = cubic((10, 120), (74, 58), (182, 58), (246, 120))
    tail = Polygon([(128, 196), (162, 242), (94, 242)])
    cuts = unary_union([line([(128, 0), (128, 256)]), line(bow)])
    return unary_union([soften(body, 5).difference(cuts), soften(tail, 4).difference(line([(128, 190), (128, 210)], CUT))])


def quarters():
    """The four pillars as plain silhouettes, one per quarter: the Magnus mark and the app icon."""
    leaf_q = Polygon(cubic((14, 114), (4, 44), (44, 10), (114, 14)) + cubic((114, 14), (118, 84), (84, 122), (14, 114)))
    coin_q = Point(192, 64).buffer(52, 40)
    flame_q = Polygon(cubic((64, 136), (74, 168), (114, 180), (110, 210)) + cubic((110, 210), (106, 254), (22, 254), (18, 210))
                      + cubic((18, 210), (14, 180), (54, 168), (64, 136)))
    kite_q = soften(Polygon([(192, 134), (250, 192), (192, 250), (134, 192)]), 4)
    return {"health": soften(leaf_q, 3), "wealth": coin_q, "wisdom": soften(flame_q, 2), "joy": kite_q}


def path(shape):
    polys = shape.geoms if isinstance(shape, MultiPolygon) else [shape]
    out = []
    for p in polys:
        if p.area < 12:
            continue
        for ring in [p.exterior, *p.interiors]:
            pts = list(ring.simplify(0.35).coords)[:-1]
            out.append("M" + "L".join(f"{x:.4g},{y:.4g}" for x, y in pts) + "Z")
    return "".join(out)


q = quarters()
marks = {"health": leaf(), "wealth": coin(), "wisdom": diya(), "joy": kite(), "magnus": unary_union(list(q.values()))}
print(json.dumps({"marks": {k: path(v) for k, v in marks.items()}, "quarters": {k: path(v) for k, v in q.items()}}, indent=1))
