#!/usr/bin/env python3
"""Dev server for the probe page.

Serves web/ and stores what the phone sends back:
  POST /api/log  -> appended to logs/probe.log
  POST /api/rec  -> saved as recordings/rec-<time>.json
  GET /fixtures/<name> -> tests/fixtures/<name>
  /mock-ai/v1/models, /mock-ai/v1/chat/completions -> a fake OpenAI-compatible API (streams a canned answer)

Binds 127.0.0.1 only; the phone reaches it through `adb reverse`.
"""
import argparse
import json
import time
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
RECORDINGS = ROOT / "recordings"
FIXTURES = ROOT / "tests" / "fixtures"
LOGS = ROOT / "logs"
MAX_BODY = 20 * 1024 * 1024


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        # /fixtures/<name> serves test recordings, e.g. game.html?replay=/fixtures/x8-throw-sheng.json
        if path.startswith("/fixtures/"):
            name = Path(path.split("?", 1)[0]).name
            return str(FIXTURES / name)
        return super().translate_path(path)

    def do_GET(self):
        if self.path.startswith("/mock-ai/v1/models"):
            if self.headers.get("Authorization") != "Bearer test-key":
                self._json({"error": {"message": "bad key"}}, status=401)
                return
            self._json({"object": "list", "data": [{"id": "mock-fast"}, {"id": "mock-slow"}]})
            return
        super().do_GET()

    def mock_chat(self, data):
        model = data.get("model")
        answer = (
            "**典故**\n苏小妹出题考新郎秦少游（这是模拟接口的回答，模型 %s）。\n"
            "**签意**\n两人有意却未成，心意相通，缘分天定。\n"
            "**解答**\n你问的事会有波折，但能成。" % model
        )
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for i in range(0, len(answer), 6):
            chunk = {"choices": [{"delta": {"content": answer[i:i + 6]}}]}
            self.wfile.write(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n".encode())
            self.wfile.flush()
            time.sleep(0.03)
        self.wfile.write(b"data: [DONE]\n\n")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            self.send_error(413)
            return
        body = self.rfile.read(length)
        try:
            data = json.loads(body)
        except ValueError:
            self.send_error(400, "bad json")
            return
        now = datetime.now()
        if self.path.startswith("/mock-ai/v1/chat/completions"):
            self.mock_chat(data)
            return
        if self.path == "/api/log":
            LOGS.mkdir(exist_ok=True)
            with open(LOGS / "probe.log", "a", encoding="utf-8") as f:
                stamp = now.isoformat(timespec="milliseconds")
                f.write(f"{stamp} {json.dumps(data, ensure_ascii=False)}\n")
            self._json({"ok": True})
        elif self.path == "/api/rec":
            RECORDINGS.mkdir(exist_ok=True)
            name = f"rec-{now.strftime('%Y%m%d-%H%M%S-%f')[:-3]}.json"
            (RECORDINGS / name).write_bytes(body)
            self._json({"ok": True, "name": name})
        else:
            self.send_error(404)

    def _json(self, obj, status=200):
        payload = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8787)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, directory=str(WEB)))
    print(f"serving {WEB} on http://127.0.0.1:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
