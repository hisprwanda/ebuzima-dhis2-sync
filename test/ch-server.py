# Minimal ClickHouse HTTP interface on top of chdb (embedded real ClickHouse engine) for tests.
import sys, json, base64
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs
from chdb import session
sess = session.Session()
USER, PASS = 'sync_reader', 's3cret!ü'
LOG = open('/tmp/ch-sql.log', 'w')
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*'); self.send_header('Access-Control-Allow-Headers', 'authorization,content-type'); self.send_header('Access-Control-Allow-Methods', 'POST,GET,OPTIONS')
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); sql = self.rfile.read(n).decode()
        auth = self.headers.get('Authorization', '')
        ok = False
        if auth.startswith('Basic '):
            ok = base64.b64decode(auth[6:]).decode() == f'{USER}:{PASS}'
        if not ok:
            self.send_response(403); self._cors(); self.end_headers(); self.wfile.write(b'Code: 516. DB::Exception: sync_reader: Authentication failed'); return
        db = parse_qs(urlparse(self.path).query).get('database', [''])[0]
        LOG.write(sql.replace('\n', ' ') + '\n'); LOG.flush()
        try:
            if db: sess.query(f'USE `{db}`')
            r = sess.query(sql.replace('FORMAT JSON', 'FORMAT JSON') if 'FORMAT' in sql else sql + ' FORMAT JSON', 'JSON')
            out = str(r).encode()
            self.send_response(200); self._cors(); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(out)
        except Exception as e:
            self.send_response(500); self._cors(); self.end_headers(); self.wfile.write(('Code: 62. DB::Exception: ' + str(e)).encode())
if __name__ == '__main__':
    port = int(sys.argv[1]); 
    for stmt in open(sys.argv[2]).read().split(';\n'):
        if stmt.strip(): sess.query(stmt)
    HTTPServer(('127.0.0.1', port), H).serve_forever()
