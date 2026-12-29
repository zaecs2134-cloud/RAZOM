"""RAZOM. Підключення розширень через FastAPI, без нового процесу."""
from pathlib import Path
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from main import app
from . import rooms, assistant, voice

router = APIRouter(prefix="/plus")
for component in (rooms, assistant, voice):
    router.include_router(component.router)

FILES = {"plus.js", "plus.css", "worker.js", "translation.js", "transformers.min.js", "leaflet.js",
         "leaflet.css", "images/layers.png", "images/layers-2x.png", "images/marker-icon.png",
         "images/marker-icon-2x.png", "images/marker-shadow.png"}

@router.get("/static/{name:path}", include_in_schema=False)
def assets(name: str):
    if name not in FILES:
        raise HTTPException(404)
    headers = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}
    if name == "worker.js":
        headers["Content-Security-Policy"] = (
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net; "
            "worker-src 'none'; connect-src https://cdn.jsdelivr.net https://huggingface.co "
            "https://*.huggingface.co https://*.hf.co blob:;"
        )
    if name == "translation.js":
        headers["Content-Security-Policy"] = (
            "default-src 'none'; script-src 'wasm-unsafe-eval' blob:; worker-src 'none'; "
            "connect-src https://cdn.jsdelivr.net/npm/@browsermt/bergamot-translator@0.4.9/worker/ "
            "https://storage.googleapis.com/storage/v1/b/moz-fx-translations-data--303e-prod-translations-data/o/;"
        )
    return FileResponse(Path(__file__).parent / "assets" / name, headers=headers)

@app.middleware("http")
async def private_responses(request: Request, call_next):
    response = await call_next(request)
    if not request.url.path.startswith("/plus/static/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response
