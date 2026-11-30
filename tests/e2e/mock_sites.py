# -*- coding: utf-8 -*-
"""HTTPS-заглушка сайтів ChatGPT / Claude для e2e-тесту браузерного розширення.

Браузер запускається з --host-resolver-rules="MAP chatgpt.com 127.0.0.1:<port>" і
--ignore-certificate-errors, тож content script розширення бачить «chatgpt.com»,
а насправді — цю сторінку. Сторінка імітує лише технічні ознаки генерації
(кнопка stop-button / атрибут data-is-streaming); жодних реальних сайтів не відкривається.

    python mock_sites.py <port> <cert.pem> <key.pem>
"""
import ssl
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PAGE = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>mock</title></head>
<body><form><textarea></textarea><button id="send" aria-label="Send">send</button></form>
<div id="msgs"></div>
<script>
  // керування з тесту через CDP: startGen() / stopGen()
  window.startGen = () => {
    if (location.hostname.includes('claude')) {
      document.getElementById('msgs').innerHTML = '<div data-is-streaming="true">...</div>';
    } else {
      const b = document.createElement('button'); b.dataset.testid = 'stop-button'; b.id = 'stop';
      document.querySelector('form').appendChild(b);
    }
  };
  window.stopGen = () => {
    const s = document.getElementById('stop'); if (s) s.remove();
    document.getElementById('msgs').innerHTML = '<div data-is-streaming="false">done</div>';
  };
</script></body></html>""".encode("utf-8")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        self.end_headers()
        self.wfile.write(PAGE)


if __name__ == "__main__":
    port, cert, key = int(sys.argv[1]), sys.argv[2], sys.argv[3]
    httpd = ThreadingHTTPServer(("127.0.0.1", port), H)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    print("ready", flush=True)
    httpd.serve_forever()
