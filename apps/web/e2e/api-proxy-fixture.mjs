// Sits between the web server and the trail API in e2e, so a test can take the API "down".
// POST /__down makes trail reads (/v1/trails…) fail with 503 until POST /__up; sign-in and the rest keep working,
// so tests running alongside aren't affected. Everything passes through unchanged otherwise.
import { createServer, request as httpRequest } from "node:http";

const PORT = 3195;
const API_PORT = 3196;
let down = false;

createServer((req, res) => {
  if (req.method === "POST" && (req.url === "/__down" || req.url === "/__up")) {
    down = req.url === "/__down";
    res.writeHead(204).end();
    return;
  }
  if (down && req.url?.startsWith("/v1/trails")) {
    res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"down"}');
    return;
  }
  const upstream = httpRequest({ host: "127.0.0.1", port: API_PORT, path: req.url, method: req.method, headers: req.headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on("error", () => res.writeHead(502).end());
  req.pipe(upstream);
}).listen(PORT, "127.0.0.1");
