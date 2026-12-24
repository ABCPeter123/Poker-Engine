"""Vercel-hosted Pokerist card-review API and static browser app.

Uploaded frames are decoded and analyzed in memory. This function does not
write screenshots or frame contents to persistent storage.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
from threading import Lock
from urllib.parse import urlsplit

os.environ.setdefault("OMP_THREAD_LIMIT", "1")

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response
from starlette.concurrency import run_in_threadpool
from PIL import Image, UnidentifiedImageError

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "pokerist"))
from review import normalize, review_image  # noqa: E402

Image.MAX_IMAGE_PIXELS = 12_000_000
MAX_IMAGE_BYTES = 4_000_000
MAX_IMAGE_SIDE = 4096
MAX_IMAGE_PIXELS = 12_000_000
MAX_RESPONSE_BYTES = 4_000_000
SESSION_RE = re.compile(r"^[A-Za-z0-9-]{8,80}$")
STATIC_FILES = {
    path.name
    for path in ROOT.iterdir()
    if path.is_file() and path.suffix.lower() in {".html", ".js", ".css"}
}
RECOGNITION_LOCK = Lock()
NUMERIC_OCR_NOTE = (
    "Hosted card recognition is available. Numeric OCR is not bundled on Vercel; "
    "enter pot, stack, and bet values manually."
)

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


def _json(payload: dict, status_code: int = 200) -> Response:
    """Keep function responses below Vercel's default response body limit."""
    body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(body) > MAX_RESPONSE_BYTES:
        result = payload.get("result")
        if isinstance(result, dict):
            evidence = result.get("saved_field_evidence")
            if isinstance(evidence, dict):
                for item in evidence.values():
                    if isinstance(item, dict):
                        item.pop("png_base64", None)
            body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(body) > MAX_RESPONSE_BYTES:
        result = payload.get("result")
        if isinstance(result, dict):
            result.pop("saved_field_evidence", None)
            body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(body) > MAX_RESPONSE_BYTES:
        raise HTTPException(500, "Recognition response exceeded the hosted response limit.")
    return Response(
        body,
        status_code=status_code,
        media_type="application/json",
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


def _same_origin(request: Request) -> bool:
    origin = request.headers.get("origin")
    host = request.headers.get("host", "").lower()
    if not origin or not host:
        return False
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    if parsed.scheme not in {"https", "http"} or parsed.netloc.lower() != host:
        return False
    if parsed.scheme == "http" and host.split(":", 1)[0] not in {"localhost", "127.0.0.1"}:
        return False
    return True


def _authorized_practice(request: Request) -> None:
    if not _same_origin(request):
        raise HTTPException(403, "Use the same-origin Poker Engine page to send frames.")
    if request.headers.get("x-practice-consent") != "yes":
        raise HTTPException(403, "Enable private-practice frame consent before recognition.")


def _valid_session(request: Request) -> str:
    session = request.headers.get("x-frame-session", "")
    if not SESSION_RE.fullmatch(session):
        raise HTTPException(400, "Invalid frame session.")
    return session


async def _load_frame(request: Request) -> tuple[Image.Image, bytes, int, int]:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type not in {"image/png", "image/jpeg"}:
        raise HTTPException(415, "Send a PNG or JPEG image.")
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > MAX_IMAGE_BYTES:
                raise HTTPException(413, "Frame exceeds the 4 MB hosted limit.")
        except ValueError:
            raise HTTPException(400, "Invalid content length.") from None
    raw = await request.body()
    if not 24 <= len(raw) <= MAX_IMAGE_BYTES:
        raise HTTPException(413, "Frame must be between 24 bytes and 4 MB.")
    try:
        with Image.open(io.BytesIO(raw), formats=("PNG", "JPEG")) as original:
            width, height = original.size
            if (
                width < 1
                or height < 1
                or width > MAX_IMAGE_SIDE
                or height > MAX_IMAGE_SIDE
                or width * height > MAX_IMAGE_PIXELS
            ):
                raise HTTPException(413, "Image dimensions exceed the hosted limit.")
            expected = "PNG" if content_type == "image/png" else "JPEG"
            if original.format != expected:
                raise HTTPException(415, "Image bytes do not match the content type.")
            original.load()
            image = normalize(original)
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError):
        raise HTTPException(400, "Image could not be decoded.") from None
    return image, raw, width, height


async def _analyze(image: Image.Image, source: str, *, enhanced: bool) -> dict:
    if not RECOGNITION_LOCK.acquire(blocking=False):
        raise HTTPException(429, "Another frame is being analyzed. Try again shortly.")
    try:
        return await run_in_threadpool(
            review_image, image, None, None, source, enhanced=enhanced
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(422, "Frame recognition failed for this image.") from None
    finally:
        RECOGNITION_LOCK.release()


@app.get("/api/health")
def health() -> Response:
    return _json({
        "status": "ready",
        "recognizer": "Pokerist card templates",
        "numeric_ocr": "unavailable",
        "frame_storage": "disabled",
    })


@app.post("/api/practice-ready")
def practice_ready(request: Request) -> Response:
    _authorized_practice(request)
    _valid_session(request)
    return _json({
        "ready": True,
        "ocr": False,
        "ocr_error": NUMERIC_OCR_NOTE,
        "ocr_backend": "Vercel hosted card recognizer",
    })


@app.post("/api/practice-frame")
async def practice_frame(request: Request) -> Response:
    _authorized_practice(request)
    _valid_session(request)
    raw_sequence = request.headers.get("x-frame-sequence", "")
    if not raw_sequence.isdigit() or not 1 <= int(raw_sequence) <= 2_147_483_647:
        raise HTTPException(400, "Invalid frame sequence.")
    image, _, _, _ = await _load_frame(request)
    result = await _analyze(image, "Vercel authorized-practice frame", enhanced=False)
    wants_ocr = request.headers.get("x-frame-ocr") == "yes"
    return _json({
        "result": result,
        "sequence": int(raw_sequence),
        "ocr_sampled": False,
        "ocr_status": {
            "backend": "unavailable",
            "state": "unavailable" if wants_ocr else "disabled",
            "detail": NUMERIC_OCR_NOTE if wants_ocr else None,
        },
    })


@app.post("/api/review-frame")
async def review_frame(request: Request) -> Response:
    if not _same_origin(request):
        raise HTTPException(403, "Use the same-origin Poker Engine page for frame review.")
    image, raw, width, height = await _load_frame(request)
    result = await _analyze(image, "Vercel saved-frame review", enhanced=True)
    result["input_provenance"] = {
        "sha256": hashlib.sha256(raw).hexdigest(),
        "bytes": len(raw),
        "width": width,
        "height": height,
        "format": request.headers.get("content-type", "").split(";", 1)[0].lower().replace("image/", ""),
    }
    return _json(result)


@app.get("/")
def home() -> FileResponse:
    return FileResponse(ROOT / "index.html", headers={"Cache-Control": "public, max-age=0, must-revalidate"})


@app.get("/{asset:path}")
def static_asset(asset: str) -> FileResponse:
    if asset not in STATIC_FILES:
        raise HTTPException(404, "Not found.")
    return FileResponse(
        ROOT / asset,
        headers={"Cache-Control": "public, max-age=0, must-revalidate"},
    )
