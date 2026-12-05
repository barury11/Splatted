"""Loopback-only Splatted studio. Optional desktop reconstruction via the SHARP CLI."""
import argparse
import importlib.util
import os
import sys
import json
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
    "/index.html": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    **{"/" + name: (name, "text/javascript") for name in
       ("app.js", "scene.js", "renderer.js", "depth-worker.js", "ply-worker.js")},
    "/media/apollo-3dgs.ply.gz": ("media/apollo-3dgs.ply.gz", "application/gzip"),
    "/media/apollo.jpg": ("media/apollo.jpg", "image/jpeg"),
    "/media/apollo-depth.png": ("media/apollo-depth.png", "image/png"),
}


class Studio(BaseHTTPRequestHandler):
    def headers_for(self, size, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()

    def message(self, status, text):
        data = json.dumps(text).encode()
        self.headers_for(len(data), "application/json", status)
        self.wfile.write(data)

    def valid_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in (f"localhost:{port}", f"127.0.0.1:{port}")

    def do_GET(self):
        if not self.valid_host():
            return self.message(403, "Niedozwolony host.")
        path = urlsplit(self.path).path
        if path == "/api/studio":
            return self.message(200, {"sharp": bool(self.server.sharp)})
        if path not in ASSETS:
            return self.message(404, "Brak zasobu.")
        name, mime = ASSETS[path]
        with (ROOT / name).open("rb") as source:
            self.headers_for((ROOT / name).stat().st_size, mime)
            shutil.copyfileobj(source, self.wfile)

    def do_POST(self):
        if not self.valid_host() or self.headers.get("Origin") != "http://" + self.headers.get("Host", ""):
            return self.message(403, "Otwórz studio pod lokalnym adresem.")
        if self.path != "/api/reconstruct" or not self.server.sharp:
            return self.message(404, "Polecenie sharp nie jest dostępne.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 0 < length <= 40 * 1024 * 1024:
            return self.message(413, "Wybierz zdjęcie o rozmiarze do 40 MB.")
        if not self.server.busy.acquire(blocking=False):
            return self.message(409, "Komputer jeszcze przelicza poprzednie zdjęcie.")
        try:
            from PIL import Image, UnidentifiedImageError
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                incoming = root / "photo"
                incoming.write_bytes(self.rfile.read(length))
                try:
                    with Image.open(incoming) as photo:
                        if photo.width * photo.height > 64_000_000:
                            return self.message(413, "Wybierz zdjęcie poniżej 64 megapikseli.")
                        ext = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}.get(photo.format)
                        if not ext:
                            return self.message(415, "Wybierz plik JPG, PNG lub WebP.")
                        photo.verify()
                except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
                    return self.message(415, "Nie udało się odczytać zdjęcia.")
                source = incoming.with_suffix(ext)
                incoming.rename(source)
                output = root / "scene"
                args = [self.server.sharp, str(ROOT / "studio.py"), "--predict", str(source), str(output)]
                if self.server.checkpoint:
                    args += ["--checkpoint", str(self.server.checkpoint)]
                result = subprocess.run(args, timeout=1800, check=False)
                ply = output / "photo.ply"
                if result.returncode or not ply.exists():
                    return self.message(500, "SHARP przerwał obliczenia. Szczegóły są w terminalu komputera.")
                with ply.open("rb") as stream:
                    self.headers_for(ply.stat().st_size, "application/octet-stream")
                    shutil.copyfileobj(stream, self.wfile)
        except subprocess.TimeoutExpired:
            self.message(504, "SHARP przekroczył 30 minut obliczeń.")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (ImportError, OSError) as exc:
            self.message(500, str(exc))
        finally:
            self.server.busy.release()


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
    parser.add_argument("--predict", type=Path, nargs=2, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.predict:
        predict(*args.predict, args.checkpoint)
        sys.exit(0)
    with ThreadingHTTPServer(("127.0.0.1", args.port), Studio) as server:
        server.sharp = sys.executable if importlib.util.find_spec("sharp") else None
        server.checkpoint = args.checkpoint
        server.busy = threading.Lock()
        print(f"Splatted: http://localhost:{server.server_port} | SHARP: {server.sharp or 'unavailable'}", flush=True)
        server.serve_forever()
