"""Create optimized WebP copies of C:\\RoadSense\\Pic\\P1..P3 without altering source PNGs."""

from __future__ import annotations

import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / "Pic"
OUT_DIR = ROOT / "public" / "assets" / "landing" / "images"
MANIFEST_PATH = ROOT / "src" / "features" / "landing" / "config" / "imageManifest.json"

TARGET_MAX_DIM = 960
WEBP_QUALITY = 88

SOURCE_FILES = [
    ("p1", "P1.png", "Road hazard warning sign framed in a field viewfinder"),
    ("p2", "P2.png", "Damaged concrete road divider captured at night"),
    ("p3", "P3.png", "Deep asphalt pothole reflecting evening sky along a highway"),
]


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict[str, object]] = {}

    for key, src_name, fallback_alt in SOURCE_FILES:
        src_path = SRC_DIR / src_name
        if not src_path.exists():
            raise FileNotFoundError(f"Missing original image: {src_path}")

        dst_name = f"{key}.webp"
        dst_path = OUT_DIR / dst_name

        with Image.open(src_path) as img:
            src_w, src_h = img.size
            rgb = img.convert("RGB")
            scale_dim = min(TARGET_MAX_DIM, max(src_w, src_h))
            if max(src_w, src_h) > scale_dim:
                rgb.thumbnail((scale_dim, scale_dim), Image.Resampling.LANCZOS)
            out_w, out_h = rgb.size
            rgb.save(dst_path, format="WEBP", quality=WEBP_QUALITY, method=6)

        opt_bytes = dst_path.stat().st_size
        src_bytes = src_path.stat().st_size
        manifest[key] = {
            "sourceFile": src_name,
            "sourceBytes": src_bytes,
            "src": f"/assets/landing/images/{dst_name}",
            "width": out_w,
            "height": out_h,
            "bytes": opt_bytes,
            "alt": fallback_alt,
        }
        print(
            f"Optimized {src_name} ({src_w}x{src_h}, {src_bytes} B) -> "
            f"{dst_name} ({out_w}x{out_h}, {opt_bytes} B)"
        )

    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
