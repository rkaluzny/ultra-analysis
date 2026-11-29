#!/usr/bin/env python3
"""Production entry point for Render.

Serves the analysis page and the same-origin GitHub release proxy from
serve.py.  Uses a threaded server so several engines/assets can load in
parallel.
"""
import os
from functools import partial
from http.server import ThreadingHTTPServer

from serve import Handler, ROOT


def main() -> None:
    port = int(os.environ.get('PORT', '8000'))
    handler = partial(Handler, directory=ROOT)
    with ThreadingHTTPServer(('0.0.0.0', port), handler) as httpd:
        print(f'Ultra Analysis listening on 0.0.0.0:{port}', flush=True)
        httpd.serve_forever()


if __name__ == '__main__':
    main()
