"""Runs a measuring page in the app's own web view (WKWebView), which behaves unlike Chromium with video on canvas.
Opens a small window on top for a few seconds: covered, it gets no redraws and the numbers mean nothing.

  engine/.venv/bin/python scripts/eval/masks/webkit/run.py frames        same frame for picture, mask and callback?
  engine/.venv/bin/python scripts/eval/masks/webkit/run.py cost <mode>   none, draw, read, both, readbig, bitmap
"""
import functools
import http.server
import os
import re
import sys
import threading
import time
from pathlib import Path

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import VIDEO  # noqa: E402

HERE = str(Path(__file__).parent)
PAGE, SECONDS = ("frames.html?src=/video", 25) if sys.argv[1] == "frames" else (f"cost.html?src=/video&mode={sys.argv[2]}", 14)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if not self.path.startswith("/video"):
            return super().do_GET()
        size = os.path.getsize(VIDEO)
        m = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range", "bytes=0-"))
        a = int(m[1])
        b = int(m[2]) if m[2] else min(size - 1, a + 8 * 1024 * 1024)
        self.send_response(206)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
        self.send_header("Content-Length", str(b - a + 1))
        self.end_headers()
        with open(VIDEO, "rb") as f:
            f.seek(a)
            left = b - a + 1
            try:
                while left > 0:
                    data = f.read(min(left, 1 << 20))
                    self.wfile.write(data)
                    left -= len(data)
            except OSError:
                pass  # the player went elsewhere


server = http.server.ThreadingHTTPServer(("127.0.0.1", 8798), functools.partial(Handler, directory=HERE))
threading.Thread(target=server.serve_forever, daemon=True).start()
window = webview.create_window("Misura", f"http://127.0.0.1:8798/{PAGE}", width=1000, height=600, on_top=True)


def measure():
    time.sleep(SECONDS)
    print(window.evaluate_js("report()"), flush=True)
    window.destroy()


webview.start(measure)
