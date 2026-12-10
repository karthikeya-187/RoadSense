"""Generate compact, pre-projected dark static India SVG data for the public landing map preview.

Reads the existing DataMeet / Survey of India MultiPolygon coordinates from
src/features/map/config/indiaBoundaryData.ts, projects mainland + island geometry,
major highway trunk corridors, coordinate graticules, and 14 frontend-only
demonstration markers into Web Mercator SVG coordinates, and writes
src/features/landing/config/staticMapData.ts.
"""

from __future__ import annotations

import ast
import math
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[2]
BOUNDARY_TS = ROOT / "src" / "features" / "map" / "config" / "indiaBoundaryData.ts"
OUT_TS = ROOT / "src" / "features" / "landing" / "config" / "staticMapData.ts"

VIEW_W = 1000.0
VIEW_H = 740.0
PAD_Y = 34.0

MIN_LNG = 68.18
MAX_LNG = 97.42
MIN_LAT = 6.75
MAX_LAT = 37.08


def merc_y(lat_deg: float) -> float:
    lat_rad = math.radians(max(-85.0, min(85.0, lat_deg)))
    return math.log(math.tan(math.pi / 4.0 + lat_rad / 2.0))


MERC_X0 = math.radians(MIN_LNG)
MERC_X1 = math.radians(MAX_LNG)
MERC_Y_TOP = merc_y(MAX_LAT)
MERC_Y_BOT = merc_y(MIN_LAT)

SCALE = (VIEW_H - 2.0 * PAD_Y) / (MERC_Y_TOP - MERC_Y_BOT)
CONTENT_W = (MERC_X1 - MERC_X0) * SCALE
OFFSET_X = (VIEW_W - CONTENT_W) / 2.0
OFFSET_Y = PAD_Y


def project(lng: float, lat: float) -> tuple[float, float]:
    x = OFFSET_X + (math.radians(lng) - MERC_X0) * SCALE
    y = OFFSET_Y + (MERC_Y_TOP - merc_y(lat)) * SCALE
    return (round(x, 1), round(y, 1))


def rdp(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(pts) < 3:
        return pts
    ax, ay = pts[0]
    bx, by = pts[-1]
    dx = bx - ax
    dy = by - ay
    d2 = dx * dx + dy * dy
    max_d = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        if d2 == 0.0:
            dist = math.hypot(px - ax, py - ay)
        else:
            t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / d2))
            dist = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
        if dist > max_d:
            max_d = dist
            idx = i
    if max_d > eps:
        left = rdp(pts[: idx + 1], eps)
        right = rdp(pts[idx:], eps)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def fmt_pts(pts: list[tuple[float, float]]) -> str:
    return f"M{pts[0][0]},{pts[0][1]} " + " ".join(f"L{x},{y}" for x, y in pts[1:])


HIGHWAY_CORRIDORS: list[tuple[str, list[tuple[float, float]]]] = [
    (
        "nh44",
        [
            (74.80, 34.08),
            (74.86, 32.73),
            (75.58, 31.33),
            (77.21, 28.61),
            (78.01, 27.18),
            (78.18, 26.22),
            (78.57, 25.45),
            (79.09, 21.15),
            (78.49, 17.39),
            (78.04, 15.83),
            (77.59, 12.97),
            (78.12, 9.93),
            (77.55, 8.08),
        ],
    ),
    (
        "nh48",
        [
            (77.21, 28.61),
            (75.79, 26.91),
            (73.71, 24.58),
            (72.57, 23.02),
            (73.18, 22.31),
            (72.83, 21.17),
            (72.88, 19.08),
            (73.86, 18.52),
            (74.24, 16.70),
            (74.50, 15.85),
            (75.12, 15.36),
            (77.59, 12.97),
            (80.27, 13.08),
        ],
    ),
    (
        "nh16",
        [
            (88.36, 22.57),
            (87.32, 22.35),
            (85.82, 20.30),
            (83.30, 17.69),
            (80.65, 16.51),
            (79.99, 14.44),
            (80.27, 13.08),
        ],
    ),
    (
        "nh19",
        [
            (78.01, 27.18),
            (80.33, 26.45),
            (81.85, 25.44),
            (82.97, 25.32),
            (86.43, 23.80),
            (88.36, 22.57),
        ],
    ),
    (
        "nh27",
        [
            (69.63, 21.64),
            (70.80, 22.30),
            (73.02, 26.24),
            (75.86, 25.21),
            (78.57, 25.45),
            (80.95, 26.85),
            (83.37, 26.76),
            (85.39, 26.12),
            (88.40, 26.73),
            (91.74, 26.14),
        ],
    ),
    (
        "nh53",
        [
            (72.88, 19.08),
            (73.79, 20.00),
            (77.75, 20.93),
            (79.09, 21.15),
            (81.63, 21.25),
            (83.98, 21.47),
            (87.32, 22.35),
        ],
    ),
]

DEMO_MARKERS: list[dict[str, object]] = [
    {
        "id": "demo-delhi",
        "city": "New Delhi",
        "lng": 77.21,
        "lat": 28.61,
        "category": "pothole",
        "status": "confirmed",
        "showLabel": True,
        "labelAnchor": "end",
        "dx": -11,
        "dy": 4,
    },
    {
        "id": "demo-jodhpur",
        "city": "Jodhpur",
        "lng": 73.02,
        "lat": 26.24,
        "category": "damaged_road_sign",
        "status": "unconfirmed",
        "showLabel": False,
        "labelAnchor": "end",
        "dx": -11,
        "dy": 4,
    },
    {
        "id": "demo-lucknow",
        "city": "Lucknow",
        "lng": 80.95,
        "lat": 26.85,
        "category": "road_crack",
        "status": "resolved",
        "showLabel": False,
        "labelAnchor": "start",
        "dx": 11,
        "dy": 4,
    },
    {
        "id": "demo-guwahati",
        "city": "Guwahati",
        "lng": 91.74,
        "lat": 26.14,
        "category": "pothole",
        "status": "confirmed",
        "showLabel": True,
        "labelAnchor": "middle",
        "dx": 0,
        "dy": -14,
    },
    {
        "id": "demo-ahmedabad",
        "city": "Ahmedabad",
        "lng": 72.57,
        "lat": 23.02,
        "category": "damaged_divider",
        "status": "resolved",
        "showLabel": True,
        "labelAnchor": "end",
        "dx": -11,
        "dy": 4,
    },
    {
        "id": "demo-bhopal",
        "city": "Bhopal",
        "lng": 77.41,
        "lat": 23.26,
        "category": "road_crack",
        "status": "unconfirmed",
        "showLabel": False,
        "labelAnchor": "start",
        "dx": 11,
        "dy": -6,
    },
    {
        "id": "demo-kolkata",
        "city": "Kolkata",
        "lng": 88.36,
        "lat": 22.57,
        "category": "damaged_divider",
        "status": "confirmed",
        "showLabel": True,
        "labelAnchor": "start",
        "dx": 11,
        "dy": 4,
    },
    {
        "id": "demo-nagpur",
        "city": "Nagpur",
        "lng": 79.09,
        "lat": 21.15,
        "category": "damaged_road_sign",
        "status": "confirmed",
        "showLabel": False,
        "labelAnchor": "start",
        "dx": 11,
        "dy": 4,
    },
    {
        "id": "demo-bhubaneswar",
        "city": "Bhubaneswar",
        "lng": 85.82,
        "lat": 20.30,
        "category": "pothole",
        "status": "unconfirmed",
        "showLabel": False,
        "labelAnchor": "start",
        "dx": 11,
        "dy": 4,
    },
    {
        "id": "demo-mumbai",
        "city": "Mumbai",
        "lng": 72.88,
        "lat": 19.08,
        "category": "damaged_divider",
        "status": "confirmed",
        "showLabel": True,
        "labelAnchor": "end",
        "dx": -11,
        "dy": 4,
    },
    {
        "id": "demo-hyderabad",
        "city": "Hyderabad",
        "lng": 78.49,
        "lat": 17.39,
        "category": "road_crack",
        "status": "resolved",
        "showLabel": True,
        "labelAnchor": "start",
        "dx": 11,
        "dy": 4,
    },
    {
        "id": "demo-nellore",
        "city": "Nellore",
        "lng": 79.99,
        "lat": 14.44,
        "category": "pothole",
        "status": "resolved",
        "showLabel": True,
        "labelAnchor": "start",
        "dx": 11,
        "dy": 4,
    },
    {
        "id": "demo-bengaluru",
        "city": "Bengaluru",
        "lng": 77.59,
        "lat": 12.97,
        "category": "damaged_divider",
        "status": "confirmed",
        "showLabel": True,
        "labelAnchor": "end",
        "dx": -11,
        "dy": 4,
    },
    {
        "id": "demo-kochi",
        "city": "Kochi",
        "lng": 76.27,
        "lat": 9.93,
        "category": "damaged_road_sign",
        "status": "unconfirmed",
        "showLabel": True,
        "labelAnchor": "end",
        "dx": -11,
        "dy": 4,
    },
]


def main() -> None:
    txt = BOUNDARY_TS.read_text(encoding="utf-8")
    m = re.search(r"export const INDIA_BOUNDARY_PARTS[^=]*=\s*(\[.*\]);", txt, re.S)
    if not m:
        raise RuntimeError("Could not parse INDIA_BOUNDARY_PARTS")
    parts = ast.literal_eval(m.group(1))

    land_commands: list[str] = []
    for i, (bbox, flat) in enumerate(parts):
        w_deg = bbox[2] - bbox[0]
        h_deg = bbox[3] - bbox[1]
        if i > 0 and max(w_deg, h_deg) < 0.14:
            continue
        raw_pts = [(flat[j], flat[j + 1]) for j in range(0, len(flat), 2)]
        simp = rdp(raw_pts, 0.055 if i == 0 else 0.03)
        if len(simp) < 3:
            continue
        proj = [project(lng, lat) for lng, lat in simp]
        # Deduplicate adjacent rounded points
        dedup: list[tuple[float, float]] = [proj[0]]
        for pt in proj[1:]:
            if pt != dedup[-1]:
                dedup.append(pt)
        if len(dedup) < 3:
            continue
        land_commands.append(fmt_pts(dedup) + " Z")

    land_path = " ".join(land_commands)

    corridor_paths: list[str] = []
    for _, waypoints in HIGHWAY_CORRIDORS:
        proj_w = [project(lng, lat) for lng, lat in waypoints]
        corridor_paths.append(fmt_pts(proj_w))

    lat_lines = []
    for lat in (10, 15, 20, 25, 30, 35):
        _, y = project(MIN_LNG, float(lat))
        lat_lines.append({"label": f"{lat}N", "y": y})

    lng_lines = []
    for lng in (70, 75, 80, 85, 90, 95):
        x, _ = project(float(lng), MIN_LAT)
        lng_lines.append({"label": f"{lng}E", "x": x})

    lines = [
        "/*",
        " * Strictly frontend-only static preview map data pre-projected from Survey of India / DataMeet",
        " * boundary coordinates. Never persisted to Supabase or mixed into platform analytics.",
        " */",
        "",
        'export type DemoHazardCategory = "pothole" | "road_crack" | "damaged_divider" | "damaged_road_sign";',
        'export type DemoHazardStatus = "unconfirmed" | "confirmed" | "resolved";',
        "",
        "export interface DemoMapMarker {",
        "  readonly id: string;",
        "  readonly city: string;",
        "  readonly x: number;",
        "  readonly y: number;",
        "  readonly category: DemoHazardCategory;",
        "  readonly status: DemoHazardStatus;",
        "  readonly showLabel: boolean;",
        '  readonly labelAnchor: "start" | "middle" | "end";',
        "  readonly dx: number;",
        "  readonly dy: number;",
        "}",
        "",
        f"export const STATIC_MAP_VIEWBOX = \"0 0 {int(VIEW_W)} {int(VIEW_H)}\" as const;",
        f"export const STATIC_MAP_WIDTH = {int(VIEW_W)};",
        f"export const STATIC_MAP_HEIGHT = {int(VIEW_H)};",
        "",
        f'export const INDIA_LANDMASS_SVG_PATH = "{land_path}";',
        "",
        "export const INDIA_CORRIDOR_PATHS: readonly string[] = [",
    ]
    for path_d in corridor_paths:
        lines.append(f'  "{path_d}",')
    lines.append("];")
    lines.append("")
    lines.append(
        "export const STATIC_MAP_LAT_GRID: readonly { readonly label: string; readonly y: number }[] = ["
    )
    for row in lat_lines:
        lines.append(f'  {{ label: "{row["label"]}", y: {row["y"]} }},')
    lines.append("];")
    lines.append("")
    lines.append(
        "export const STATIC_MAP_LNG_GRID: readonly { readonly label: string; readonly x: number }[] = ["
    )
    for col in lng_lines:
        lines.append(f'  {{ label: "{col["label"]}", x: {col["x"]} }},')
    lines.append("];")
    lines.append("")
    lines.append("export const DEMO_MAP_MARKERS: readonly DemoMapMarker[] = [")
    for item in DEMO_MARKERS:
        x, y = project(float(item["lng"]), float(item["lat"]))  # type: ignore[arg-type]
        lines.append(
            f'  {{ id: "{item["id"]}", city: "{item["city"]}", x: {x}, y: {y}, '
            f'category: "{item["category"]}", status: "{item["status"]}", '
            f'showLabel: {"true" if item["showLabel"] else "false"}, '
            f'labelAnchor: "{item["labelAnchor"]}", dx: {item["dx"]}, dy: {item["dy"]} }},'
        )
    lines.append("];")
    lines.append("")

    OUT_TS.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {OUT_TS} ({OUT_TS.stat().st_size} bytes, {len(land_commands)} polygons, {len(DEMO_MARKERS)} markers)")


if __name__ == "__main__":
    main()
