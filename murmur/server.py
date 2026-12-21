"""The local web server behind the page. Only this Mac can reach it."""
import json
import logging
import mimetypes
import shutil
import subprocess
import sys
import time
from pathlib import Path

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException
from starlette.middleware import Middleware
from starlette.requests import ClientDisconnect
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from . import __version__
from .library import NotFound

log = logging.getLogger("murmur")
WEB = Path(__file__).parent / "web"
SOUND = {".m4a": "audio/mp4", ".m4b": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".aac": "audio/aac", ".caf": "audio/x-caf", ".opus": "audio/ogg"}
ROOM = 300_000_000  # leave this much of the disk free


class OnlyThisPage:
    """Other websites open in the same browser must not be able to read or change anything here.

    Also notes when a page was last seen, so Murmur can close itself once nobody is looking.
    """

    def __init__(self, app, seen):
        self.app, self.seen = app, seen

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = {k: v.decode("latin-1") for k, v in scope["headers"]}
            host = headers.get(b"host", "").rsplit(":", 1)[0]
            path = scope["path"]
            needs_mark = path.startswith("/api/") and not path.endswith("/audio")
            if host not in ("127.0.0.1", "localhost") or (needs_mark and b"x-murmur" not in headers):
                return await JSONResponse({"error": "Not allowed"}, 403)(scope, receive, send)
            self.seen.last = time.monotonic()
            if not path.startswith("/api/"):
                return await self.app(scope, receive, _fresh(send))
        await self.app(scope, receive, send)


def _fresh(send):
    """After an update the browser must not run the old page."""

    async def wrapped(message):
        if message["type"] == "http.response.start":
            message["headers"] = [*message["headers"], (b"cache-control", b"no-cache")]
        await send(message)

    return wrapped


class Seen:
    def __init__(self):
        self.last = time.monotonic()


def create_app(library, jobs, quit=None):
    async def state(request):
        return JSONResponse({**library.state(), "version": __version__})

    async def hello(request):
        return JSONResponse({"app": "murmur", "version": __version__})

    async def search(request):
        return JSONResponse({"ids": await run_in_threadpool(library.search, request.query_params.get("q", ""))})

    async def one(request):
        id = request.path_params["id"]
        with library.lock:
            f = library.public(library.get(id))
            return JSONResponse({**f, "segments": jobs.lines(id)})

    async def upload(request):
        q = request.query_params
        original = Path(q.get("name", "")).name or "recording"
        try:
            settings = json.loads(q.get("settings", "{}"))
            speakers = settings.get("speakers")
            settings = {
                "restore": bool(settings.get("restore")),
                "vocab": str(settings.get("vocab", "")),
                "speakers": "auto" if speakers == "auto" else max(1, min(20, int(speakers))) if speakers else None,
            }
        except (ValueError, TypeError, AttributeError):
            raise HTTPException(400, "Bad settings") from None
        size = int(request.headers.get("content-length") or 0)
        if shutil.disk_usage(library.data).free - size < ROOM:
            raise HTTPException(507, "There is not enough free space on this Mac for this recording.")
        id = library.new_id()
        folder = library.data / id
        folder.mkdir(parents=True)
        suffix = "".join(c for c in Path(original).suffix.lower() if c.isalnum() or c == ".")[:8]
        target = folder / f"audio{suffix}"
        got = 0
        try:
            with open(target, "wb") as out:
                async for block in request.stream():
                    got += len(block)
                    await run_in_threadpool(out.write, block)
            if not got or (size and got != size):
                raise HTTPException(400, "The file is empty or did not arrive whole.")
            f = library.add(id, Path(original).stem, fileName=original, folder=q.get("folder", ""), settings=settings, audio=target.name, audioSize=got)
        except (HTTPException, ClientDisconnect, OSError):
            shutil.rmtree(folder, ignore_errors=True)
            raise
        jobs.add(id)
        return JSONResponse(library.public(f), 201)

    async def change(request):
        id, body = request.path_params["id"], await request.json()

        def apply():
            if "name" in body:
                library.rename(id, str(body["name"]))
            if "folder" in body:
                library.move(id, body["folder"])
            if "texts" in body:
                library.edit(id, body["texts"], body.get("before"))
            return library.public(library.get(id))

        return JSONResponse(await run_in_threadpool(apply))

    async def remove(request):
        await run_in_threadpool(jobs.delete, request.path_params["id"])
        return JSONResponse({})

    async def act(request):
        action = {"pause": jobs.pause, "resume": jobs.resume, "again": jobs.again}.get(request.path_params["action"])
        if not action:
            raise HTTPException(404)
        await run_in_threadpool(action, request.path_params["id"])
        return JSONResponse({})

    async def speaker(request):
        body = await request.json()
        k = str(request.path_params["k"])
        return JSONResponse(await run_in_threadpool(library.name_speaker, request.path_params["id"], k, str(body["name"]).strip()))

    async def audio(request):
        id = request.path_params["id"]
        path = library.audio_path(id)
        if not path:
            raise HTTPException(404)
        kind = SOUND.get(path.suffix) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        name = library.get(id)["fileName"] if "download" in request.query_params else None
        return FileResponse(path, media_type=kind, filename=name)

    async def merge(request):
        body = await request.json()
        return JSONResponse(library.public(await run_in_threadpool(library.merge, body["ids"], str(body.get("name", "")).strip())), 201)

    async def new_folder(request):
        return JSONResponse(library.add_folder(str((await request.json())["name"])), 201)

    async def change_folder(request):
        library.set_terms(request.path_params["id"], str((await request.json())["vocab"]))
        return JSONResponse({})

    async def reveal(request):
        if sys.platform == "darwin":
            await run_in_threadpool(subprocess.run, ["open", str(library.root)])
        return JSONResponse({"folder": str(library.root)})

    async def leave(request):
        if quit:
            quit()
        return JSONResponse({})

    async def not_found(request, e):
        return JSONResponse({"error": "This file is no longer here."}, 404)

    async def refused(request, e):
        return JSONResponse({"error": str(e)}, 409)

    async def http_error(request, e):
        return JSONResponse({"error": e.detail}, e.status_code)

    async def disk(request, e):
        log.exception("disk trouble", exc_info=e)
        full = getattr(e, "errno", None) == 28
        return JSONResponse({"error": "The disk is full, so this was not saved. Free some space and try again." if full else f"Could not save ({e})."}, 507 if full else 500)

    async def broken(request, e):
        return JSONResponse({"error": f"Something went wrong ({type(e).__name__}). Details are in murmur.log."}, 500)

    routes = [
        Route("/api/hello", hello),
        Route("/api/state", state),
        Route("/api/search", search),
        Route("/api/files", upload, methods=["POST"]),
        Route("/api/merge", merge, methods=["POST"]),
        Route("/api/files/{id}", one),
        Route("/api/files/{id}", change, methods=["PATCH"]),
        Route("/api/files/{id}", remove, methods=["DELETE"]),
        Route("/api/files/{id}/audio", audio),
        Route("/api/files/{id}/speakers/{k:int}", speaker, methods=["POST"]),
        Route("/api/files/{id}/{action}", act, methods=["POST"]),
        Route("/api/folders", new_folder, methods=["POST"]),
        Route("/api/folders/{id}", change_folder, methods=["PATCH"]),
        Route("/api/reveal", reveal, methods=["POST"]),
        Route("/api/quit", leave, methods=["POST"]),
        Mount("/", StaticFiles(directory=WEB, html=True)),
    ]
    handlers = {NotFound: not_found, ValueError: refused, HTTPException: http_error, OSError: disk, Exception: broken}
    seen = Seen()
    app = Starlette(routes=routes, exception_handlers=handlers, middleware=[Middleware(OnlyThisPage, seen=seen)])
    app.state.seen = seen
    return app
