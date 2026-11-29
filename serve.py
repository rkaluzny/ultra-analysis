#!/usr/bin/env python3
"""Development server with the COOP/COEP headers required for WASM threads."""
import argparse
import functools
import http.server
import os
import socketserver
import urllib.request
import re
import shutil

ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Cache-Control', 'no-store' if getattr(self, '_no_store', False)
                         else 'public, max-age=3600')
        super().end_headers()

    def guess_type(self, path):
        if path.endswith('.wasm'):
            return 'application/wasm'
        if path.endswith('.js'):
            return 'text/javascript; charset=utf-8'
        if path.endswith('.mjs'):
            return 'text/javascript; charset=utf-8'
        return super().guess_type(path)

    def log_message(self, fmt, *args):
        if os.environ.get('VERBOSE'):
            super().log_message(fmt, *args)

    def do_HEAD(self):
        if self.path.startswith('/gh/'):
            self.proxy_release(head_only=True)
        elif self.path.startswith('/js/snippets/'):
            self.proxy_snippet(head_only=True)
        else:
            super().do_HEAD()

    def do_GET(self):
        if self.path.startswith('/gh/'):
            self.proxy_release(head_only=False)
        elif self.path.startswith('/js/snippets/'):
            self.proxy_snippet(head_only=False)
        else:
            super().do_GET()

    def proxy_snippet(self, head_only=False):
        """Legacy /js/snippets/<engine>/... paths resolve to the repo's main branch."""
        parts = self.path.split('?', 1)[0].split('/')[3:]
        if len(parts) < 3:
            self.send_error(400, 'Invalid snippet path')
            return
        engine = parts[0]
        file = 'snippets/' + '/'.join(parts[1:])
        self.proxy_github('rkaluzny', f'{engine}-wasm', file, head_only)

    def proxy_release(self, head_only=False):
        """Stream a GitHub release asset through this origin (CORS/COEP safe)."""
        path = self.path.split('?', 1)[0]
        parts = path[len('/gh/'):].split('/')
        is_raw = len(parts) >= 5 and parts[2:4] == ['raw', 'main']
        if is_raw:
            owner, repo, file = parts[0], parts[1], '/'.join(parts[4:])
        elif len(parts) >= 6 and parts[2:5] == ['releases', 'latest', 'download']:
            owner, repo, file = parts[0], parts[1], '/'.join(parts[5:])
        else:
            self.send_error(400, 'Invalid release path')
            return
        self.proxy_github(owner, repo, file, head_only)

    def proxy_github(self, owner, repo, file, head_only):
        self._no_store = True  # never let an edge cache a broken proxy response
        if file.startswith('snippets/') or '/snippets/' in file:
            target = f'https://raw.githubusercontent.com/{owner}/{repo}/main/{file}'
        else:
            target = f'https://github.com/{owner}/{repo}/releases/latest/download/{file}'
        allowed = ((owner == 'rkaluzny' and repo.endswith('-wasm'))
                   or (owner == 'nmrugg' and repo == 'stockfish.js'))
        if not allowed or '..' in file:
            self.send_error(403, 'Repository not allowed')
            return

        # JS glue is tiny and needs a rewrite; large binaries must be streamed
        # so the proxy does not hold hundreds of MB in memory on Render.
        # A GET must really be a GET: GitHub answers HEAD with a body, but some
        # runtimes discard it, leaving a declared Content-Length with no data
        # (the edge then turns that into a 502 HTML page).
        buffer_body = file.endswith(('.js', '.mjs'))
        try:
            request = urllib.request.Request(
                target, headers={'User-Agent': 'UltraAnalysis/1.0'},
                method='HEAD' if head_only else 'GET')
            with urllib.request.urlopen(request, timeout=300) as remote:
                data = b''
                if buffer_body and not head_only:
                    data = remote.read()
                    if data and owner == 'rkaluzny':
                        engine = repo[:-5] if repo.endswith('-wasm') else repo
                        text = data.decode('utf-8', 'replace')
                        # Only import paths change; wasm-bindgen's import-map
                        # keys must stay exactly as the module expects.
                        text = re.sub(r"(from\s*['\"])\./snippets/([^'\"]+)(['\"])",
                                      lambda m: (f"{m.group(1)}/gh/rkaluzny/{engine}-wasm/raw/main/"
                                                 f"snippets/{m.group(2)}{m.group(3)}"),
                                      text)
                        data = text.encode('utf-8')

                upstream_length = remote.headers.get('Content-Length')
                upstream_etag = remote.headers.get('ETag')
                self.send_response(200)
                self.send_header('Content-Type', self.release_content_type(file))
                self.send_header('Content-Length', str(len(data)) if buffer_body and not head_only
                                 else (upstream_length or '0'))
                if upstream_etag:
                    self.send_header('ETag', upstream_etag)
                self.end_headers()
                if head_only:
                    return
                if buffer_body:
                    self.wfile.write(data)
                else:
                    shutil.copyfileobj(remote, self.wfile, length=64 * 1024)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the browser went away mid-download
        except Exception as exc:  # noqa: BLE001 - report any upstream failure
            print(f'[proxy] {target}: {exc}')
            try:
                self.send_error(502, 'GitHub release unavailable', explain=str(exc)[:200])
            except Exception:
                pass

    @staticmethod
    def release_content_type(file):
        if file.endswith('.wasm'):
            return 'application/wasm'
        if file.endswith(('.js', '.mjs')):
            return 'text/javascript'
        if file.endswith('.zst'):
            return 'application/zstd'
        return 'application/octet-stream'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--bind', default='127.0.0.1')
    args = parser.parse_args()
    handler = functools.partial(Handler, directory=ROOT)
    with socketserver.TCPServer((args.bind, args.port), handler) as httpd:
        print(f'Serving {ROOT} at http://{args.bind}:{args.port}/')
        print('COOP/COEP headers enabled (crossOriginIsolated should be true).')
        httpd.serve_forever()


if __name__ == '__main__':
    main()
