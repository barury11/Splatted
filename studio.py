"""Splatted desktop studio and optional paired HTTPS scene delivery."""
import argparse
import importlib.util
import os
import sys
import json
import re
import secrets
from contextlib import ExitStack
import shutil
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/send": ("send.html", "text/html"),
    "/send.js": ("send.js", "text/javascript"),
    "/index.html": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    **{"/" + name: (name, "text/javascript") for name in
       ("app.js", "scene.js", "renderer.js", "depth-worker.js", "ply-worker.js")},
    "/media/apollo-3dgs.ply.gz": ("media/apollo-3dgs.ply.gz", "application/gzip"),
    "/media/apollo.jpg": ("media/apollo.jpg", "image/jpeg"),
    "/media/apollo-depth.png": ("media/apollo-depth.png", "image/png"),
}


class Room:
    def __init__(self, root, origin):
        self.root = root
        self.origin = origin
        self.writer = secrets.token_urlsafe(24)
        self.reader = secrets.token_urlsafe(24)
        self.lock = threading.Lock()
        self.latest = None
        self.state = "idle"
        self.error = ""

    def urls(self):
        return (self.origin + "/send#send=" + self.writer,
                self.origin + "/#receive=" + self.reader)

    def authorized(self, header, write=False):
        if not header.isascii():
            return False
        return secrets.compare_digest(header, "Bearer " + self.writer) or (
            not write and secrets.compare_digest(header, "Bearer " + self.reader))

    def publish(self, job):
        # The worker publishes both files only after successful reconstruction.
        with self.lock:
            old = self.latest
            self.latest = job
            self.state = "ready"
            self.error = ""
        if old:
            shutil.rmtree(self.root / old, ignore_errors=True)


def reconstruct(server, source, output):
    args = [server.sharp, str(ROOT / "studio.py"), "--predict", str(source), str(output)]
    if server.checkpoint:
        args += ["--checkpoint", str(server.checkpoint)]
    result = subprocess.run(args, timeout=1800, check=False)
    if result.returncode or not (output / "photo.ply").is_file():
        raise ValueError("SHARP przerwał obliczenia. Sprawdź terminal studia.")


def process_room(server, job, source):
    room = server.room
    try:
        reconstruct(server, source, source.parent)
        source.unlink()
        room.publish(job)
    except Exception as exc:
        with room.lock:
            room.state = "error"
            room.error = str(exc) if isinstance(exc, ValueError) else "Błąd obliczeń SHARP. Sprawdź terminal studia."
        shutil.rmtree(source.parent, ignore_errors=True)
    finally:
        server.busy.release()


class Studio(BaseHTTPRequestHandler):
    def headers_for(self, size, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()

    def message(self, status, text):
        data = json.dumps(text).encode()
        self.headers_for(len(data), "application/json", status)
        self.wfile.write(data)

    def valid_host(self):
        port = self.server.server_port
        allowed = {f"localhost:{port}", f"127.0.0.1:{port}"}
        room = getattr(self.server, "room", None)
        if room:
            allowed.add(urlsplit(room.origin).netloc)
        return self.headers.get("Host") in allowed

    def do_GET(self):
        if not self.valid_host():
            return self.message(403, "Niedozwolony host.")
        path = urlsplit(self.path).path
        room = getattr(self.server, "room", None)
        if path.startswith("/api/room"):
            auth = self.headers.get("X-Splatted-Key", "")
            if not room or not room.authorized(auth):
                return self.message(403, "Otwórz aktualny link parowania.")
            with room.lock:
                if path == "/api/room":
                    state = {"state": room.state, "scene": room.latest, "error": room.error}
                    if room.authorized(auth, write=True):
                        state["receiver"] = room.urls()[1]
                        state["sharp"] = bool(self.server.sharp)
                    return self.message(200, state)
                match = re.fullmatch(r"/api/room/([0-9a-f]{24})/(photo|volume)", path)
                if not match or match[1] != room.latest:
                    return self.message(404, "Scena została zastąpiona.")
                folder = room.root / room.latest
                item = folder / ("photo.ply" if match[2] == "volume" else "reference")
                stream = item.open("rb")
                size = os.fstat(stream.fileno()).st_size
            with stream:
                self.headers_for(size, "application/octet-stream")
                shutil.copyfileobj(stream, self.wfile)
            return
        if path == "/api/studio" and room:
            return self.message(200, {"sharp": False})
        if path == "/api/studio":
            return self.message(200, {"sharp": bool(self.server.sharp)})
        if path not in ASSETS:
            return self.message(404, "Brak zasobu.")
        name, mime = ASSETS[path]
        with (ROOT / name).open("rb") as source:
            self.headers_for((ROOT / name).stat().st_size, mime)
            shutil.copyfileobj(source, self.wfile)

    def do_POST(self):
        room = getattr(self.server, "room", None)
        origin = room.origin if room else "http://" + self.headers.get("Host", "")
        if not self.valid_host() or self.headers.get("Origin") != origin:
            return self.message(403, "Otwórz stronę nadawcy w swoim studiu.")
        if room and not room.authorized(self.headers.get("X-Splatted-Key", ""), write=True):
            return self.message(403, "Wymagany jest aktualny link nadawcy.")
        if self.path != ("/api/room/photo" if room else "/api/reconstruct") or not self.server.sharp:
            return self.message(404, "Uruchom studio w środowisku z zainstalowanym SHARP.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 0 < length <= 40 * 1024 * 1024:
            return self.message(413, "Wybierz zdjęcie o rozmiarze do 40 MB.")
        if not self.server.busy.acquire(blocking=False):
            return self.message(409, "Komputer jeszcze przelicza poprzednie zdjęcie.")
        handed_off = False
        job_dir = None
        try:
            from PIL import Image, ImageOps, UnidentifiedImageError
            if room:
                import pillow_heif
                pillow_heif.register_heif_opener()
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                incoming = root / "photo"
                if incoming.write_bytes(self.rfile.read(length)) != length:
                    return self.message(400, "Niepełny plik. Wyślij zdjęcie ponownie.")
                try:
                    with Image.open(incoming) as photo:
                        if photo.width * photo.height > 64_000_000:
                            return self.message(413, "Wybierz zdjęcie poniżej 64 megapikseli.")
                        ext = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}.get(photo.format)
                        if room and photo.format in {"HEIF", "HEIC"}:
                            ext = ".heic"
                        if not ext:
                            return self.message(415, "Wybierz plik JPG, PNG lub WebP.")
                        photo.verify()
                except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
                    return self.message(415, "Nie udało się odczytać zdjęcia.")
                source = incoming.with_suffix(ext)
                incoming.rename(source)
                output = root / "scene"
                if room:
                    job = secrets.token_hex(12)
                    job_dir = room.root / job
                    job_dir.mkdir()
                    source = Path(shutil.move(str(source), str(job_dir / source.name)))
                    # The Quest browser can display this texture even for HEIC uploads.
                    with Image.open(source) as original:
                        reference = ImageOps.exif_transpose(original).convert("RGB")
                        reference.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
                        reference.save(job_dir / "reference", format="PNG")
                    with room.lock:
                        room.state = "processing"
                        room.error = ""
                    threading.Thread(target=process_room, args=(self.server, job, source), daemon=True).start()
                    handed_off = True
                    return self.message(202, {"job": job})
                reconstruct(self.server, source, output)
                ply = output / "photo.ply"
                with ply.open("rb") as stream:
                    self.headers_for(ply.stat().st_size, "application/octet-stream")
                    shutil.copyfileobj(stream, self.wfile)
        except subprocess.TimeoutExpired:
            self.message(504, "SHARP przekroczył 30 minut obliczeń.")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (ValueError, ImportError, OSError) as exc:
            self.message(500, str(exc))
        finally:
            if not handed_off:
                if job_dir:
                    shutil.rmtree(job_dir, ignore_errors=True)
                self.server.busy.release()


def list_drain(stream):
    for _ in stream:
        pass


def predict(source, output, checkpoint):
    import torch
    from sharp.cli.predict import DEFAULT_MODEL_URL, predict_image
    from sharp.models import PredictorParams, create_predictor
    from sharp.utils.gaussians import save_ply
    from sharp.utils.io import load_rgb

    if checkpoint is None:
        checkpoint = Path(torch.hub.get_dir()) / "checkpoints" / DEFAULT_MODEL_URL.rsplit("/", 1)[1]
        if not checkpoint.exists():
            checkpoint.parent.mkdir(parents=True, exist_ok=True)
            torch.hub.download_url_to_file(DEFAULT_MODEL_URL, str(checkpoint))
    device = torch.device("cuda" if torch.cuda.is_available() else
                          "mps" if torch.backends.mps.is_available() else "cpu")
    if device.type == "cpu":
        torch.set_num_threads(min(6, os.cpu_count() or 1))
    print(f"SHARP: {device}. Loading weights…", flush=True)
    model = create_predictor(PredictorParams())
    state = torch.load(checkpoint, weights_only=True, mmap=True, map_location="cpu")
    model.load_state_dict(state, assign=True)
    del state
    model.eval().to(device)
    image, _, focal = load_rgb(source)
    print("Reconstructing…", flush=True)
    with torch.inference_mode():
        scene = predict_image(model, image, focal, device).to("cpu")
    del model
    output.mkdir(exist_ok=True)
    save_ply(scene, focal, image.shape[:2], output / "photo.ply")
    print("PLY ready.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--checkpoint", type=Path, help="Local SHARP checkpoint (optional)")
    parser.add_argument("--share", action="store_true", help="Pair a phone or PC with a Quest over HTTPS")
    parser.add_argument("--share-url", help="Existing HTTPS reverse proxy forwarding to this port")
    parser.add_argument("--predict", type=Path, nargs=2, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.predict:
        predict(*args.predict, args.checkpoint)
        sys.exit(0)
    with ExitStack() as cleanup:
        server = cleanup.enter_context(ThreadingHTTPServer(("127.0.0.1", args.port), Studio))
        server.sharp = sys.executable if importlib.util.find_spec("sharp") else None
        server.checkpoint = args.checkpoint
        server.busy = threading.Lock()
        server.room = None
        if args.share or args.share_url:
            if not server.sharp:
                parser.exit(1, "Uruchom studio w środowisku Pythona z zainstalowanym Apple SHARP.\n")
            origin = args.share_url
            if not origin and os.getenv("CODESPACE_NAME"):
                domain = os.environ.get("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN", "app.github.dev")
                origin = f"https://{os.environ['CODESPACE_NAME']}-{server.server_port}.{domain}"
            if not origin:
                cli = shutil.which("cloudflared")
                if not cli:
                    parser.exit(1, "Zainstaluj cloudflared albo podaj --share-url dla swojego tunelu HTTPS.\n")
                tunnel = subprocess.Popen([cli, "tunnel", "--url", f"http://127.0.0.1:{server.server_port}"],
                                          stderr=subprocess.STDOUT, stdout=subprocess.PIPE, text=True)
                def stop_tunnel():
                    tunnel.terminate()
                    tunnel.wait(timeout=10)
                cleanup.callback(stop_tunnel)
                print("Łączenie z tunelem HTTPS…", flush=True)
                for line in tunnel.stdout:
                    match = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
                    if match:
                        origin = match[0]
                        break
                if not origin:
                    parser.exit(1, "Nie udało się utworzyć tunelu HTTPS.\n")
                threading.Thread(target=list_drain, args=(tunnel.stdout,), daemon=True).start()
            origin = origin.rstrip("/")
            parts = urlsplit(origin)
            if parts.scheme != "https" or not parts.hostname or parts.path or parts.query or parts.fragment or parts.username:
                parser.error("--share-url wymaga adresu HTTPS bez ścieżki")
            root = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix="splatted-room-")))
            server.room = Room(root, origin)
            sender, receiver = server.room.urls()
            print(f"Telefon / PC: {sender}\nQuest: {receiver}", flush=True)
        else:
            print(f"Splatted: http://localhost:{server.server_port} | SHARP: {server.sharp or 'unavailable'}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
