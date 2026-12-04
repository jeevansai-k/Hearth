"""Serves a folder for previews with caching off: app/ui by default, or the folder given second (docs)."""
import functools, http.server, pathlib, sys

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 4173
root = pathlib.Path(__file__).resolve().parent.parent / (sys.argv[2] if len(sys.argv) > 2 else "app/ui")
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(NoCache, directory=str(root))).serve_forever()
