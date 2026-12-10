"""Prepare deployment-ready faststart Vid2.mp4 copy from C:\\RoadSense\\Vid\\Vid2.mp4.

Moves ``moov`` ahead of ``mdat`` and patches all ``stco`` / ``co64`` chunk offsets
without modifying C:\\RoadSense\\Vid\\Vid2.mp4 or re-encoding frames. Writes metadata
manifest to src/features/auth/config/authVideoManifest.json.
"""

from __future__ import annotations

import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]
SRC_PATH = ROOT / "Vid" / "Vid2.mp4"
OUT_DIR = ROOT / "public" / "assets" / "landing" / "videos"
OUT_VIDEO = OUT_DIR / "Vid2.mp4"
POSTER_PATH = OUT_DIR / "vid2-poster.webp"
MANIFEST_PATH = ROOT / "src" / "features" / "auth" / "config" / "authVideoManifest.json"

CONTAINER_BOXES = {b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts", b"dinf"}


def iter_boxes(data: memoryview | bytes, start: int = 0, end: int | None = None):
    if end is None:
        end = len(data)
    pos = start
    while pos + 8 <= end:
        size32, box_type = struct.unpack(">I4s", data[pos : pos + 8])
        hdr = 8
        if size32 == 1:
            size = struct.unpack(">Q", data[pos + 8 : pos + 16])[0]
            hdr = 16
        elif size32 == 0:
            size = end - pos
        else:
            size = size32
        if size < hdr or pos + size > end:
            raise ValueError(f"Corrupt MP4 box {box_type!r} at {pos}")
        yield bytes(box_type), pos, hdr, size
        pos += size


def patch_moov_offsets(
    moov_bytes: bytearray, delta: int, start: int = 0, end: int | None = None
) -> None:
    if end is None:
        end = len(moov_bytes)
    for box_type, pos, hdr, size in iter_boxes(moov_bytes, start, end):
        box_end = pos + size
        if box_type in CONTAINER_BOXES:
            patch_moov_offsets(moov_bytes, delta, pos + hdr, box_end)
        elif box_type == b"stco":
            count = struct.unpack(">I", moov_bytes[pos + hdr + 4 : pos + hdr + 8])[0]
            table_start = pos + hdr + 8
            for i in range(count):
                off_pos = table_start + i * 4
                old_val = struct.unpack(">I", moov_bytes[off_pos : off_pos + 4])[0]
                new_val = old_val + delta
                if new_val < 0 or new_val > 0xFFFFFFFF:
                    raise ValueError(f"stco overflow: {old_val} + {delta} = {new_val}")
                moov_bytes[off_pos : off_pos + 4] = struct.pack(">I", new_val)
        elif box_type == b"co64":
            count = struct.unpack(">I", moov_bytes[pos + hdr + 4 : pos + hdr + 8])[0]
            table_start = pos + hdr + 8
            for i in range(count):
                off_pos = table_start + i * 8
                old_val = struct.unpack(">Q", moov_bytes[off_pos : off_pos + 8])[0]
                new_val = old_val + delta
                if new_val < 0:
                    raise ValueError(f"co64 underflow: {old_val} + {delta} = {new_val}")
                moov_bytes[off_pos : off_pos + 8] = struct.pack(">Q", new_val)


def extract_video_meta(moov_bytes: bytes) -> tuple[int, int, float]:
    width = 0
    height = 0
    duration_sec = 0.0

    def walk(start: int, end: int) -> None:
        nonlocal width, height, duration_sec
        for box_type, pos, hdr, size in iter_boxes(moov_bytes, start, end):
            box_end = pos + size
            if box_type in CONTAINER_BOXES:
                walk(pos + hdr, box_end)
            elif box_type == b"mvhd":
                ver = moov_bytes[pos + hdr]
                if ver == 1:
                    timescale, duration = struct.unpack(
                        ">IQ", moov_bytes[pos + hdr + 20 : pos + hdr + 32]
                    )
                else:
                    timescale, duration = struct.unpack(
                        ">II", moov_bytes[pos + hdr + 12 : pos + hdr + 20]
                    )
                if timescale > 0:
                    duration_sec = round(duration / timescale, 2)
            elif box_type == b"tkhd":
                ver = moov_bytes[pos + hdr]
                w_off = pos + hdr + (88 if ver == 1 else 76)
                w, h = struct.unpack(">II", moov_bytes[w_off : w_off + 8])
                if (w >> 16) > 0 and (h >> 16) > 0:
                    width = w >> 16
                    height = h >> 16

    walk(8, len(moov_bytes))
    return width, height, duration_sec


def main() -> None:
    if not SRC_PATH.exists():
        raise FileNotFoundError(f"Missing original clip: {SRC_PATH}")

    raw = SRC_PATH.read_bytes()
    top_boxes = list(iter_boxes(raw))

    ftyp_slice = None
    moov_slice = None
    mdat_slices: list[tuple[int, int]] = []

    for box_type, pos, _hdr, size in top_boxes:
        if box_type == b"ftyp":
            ftyp_slice = (pos, pos + size)
        elif box_type == b"moov":
            moov_slice = (pos, pos + size)
        elif box_type == b"mdat":
            mdat_slices.append((pos, pos + size))

    if ftyp_slice is None or moov_slice is None or len(mdat_slices) != 1:
        raise RuntimeError(f"Unsupported MP4 atom layout in {SRC_PATH.name}: {top_boxes}")

    ftyp_bytes = raw[ftyp_slice[0] : ftyp_slice[1]]
    moov_bytes = bytearray(raw[moov_slice[0] : moov_slice[1]])
    old_mdat_start, old_mdat_end = mdat_slices[0]
    mdat_bytes = raw[old_mdat_start:old_mdat_end]

    new_mdat_start = len(ftyp_bytes) + len(moov_bytes)
    delta = new_mdat_start - old_mdat_start
    patch_moov_offsets(moov_bytes, delta, start=8, end=len(moov_bytes))
    width, height, duration_sec = extract_video_meta(bytes(moov_bytes))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with OUT_VIDEO.open("wb") as out:
        out.write(ftyp_bytes)
        out.write(moov_bytes)
        out.write(mdat_bytes)

    manifest: dict[str, object] = {
        "file": OUT_VIDEO.name,
        "sourceBytes": len(raw),
        "optimizedBytes": OUT_VIDEO.stat().st_size,
        "width": width,
        "height": height,
        "durationSeconds": duration_sec,
        "faststart": True,
        "videoSrc": "/assets/landing/videos/Vid2.mp4",
        "posterSrc": "/assets/landing/videos/vid2-poster.webp",
    }
    if POSTER_PATH.exists():
        manifest["posterBytes"] = POSTER_PATH.stat().st_size

    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(
        f"Prepared {OUT_VIDEO.name}: {manifest['sourceBytes']} -> {manifest['optimizedBytes']} bytes "
        f"({width}x{height}, {duration_sec}s)"
    )


if __name__ == "__main__":
    main()
