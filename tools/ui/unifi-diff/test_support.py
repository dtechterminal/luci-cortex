from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen

import support


class ReadOnlyRelay(unittest.TestCase):
    def test_cgi_exec_allows_read_commands_with_cache_buster(self):
        class Upstream(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'log output fixture')

            def log_message(self, *_args):
                pass

        with ThreadingHTTPServer(('localhost', 0), Upstream) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(support, 'ROUTER', f'http://localhost:{server.server_port}'):
                    with support.readonly_proxy('cortex') as (base, audit):
                        url = base + '/cgi-bin/cgi-exec?cache=123'
                        with urlopen(url, urlencode({'command': '/sbin/logread'}).encode(), timeout=5) as response:
                            self.assertEqual(response.read(), b'log output fixture')

                        with self.assertRaises(HTTPError) as denied:
                            urlopen(url, urlencode({'command': '/sbin/logread extra'}).encode(), timeout=5)
                        self.assertEqual(denied.exception.code, 403)
                        denied.exception.close()
                        self.assertEqual(audit['requests'], 1)
                        self.assertEqual(len(audit['blocked']), 1)
            finally:
                server.shutdown()
                thread.join(timeout=5)
