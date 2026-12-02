// Sits between the web server and the trail API in e2e, so a test can take the API "down".
// POST /__down makes every request fail with 503 until POST /__up. Everything else is forwarded to the API.
import { createServer } from "node:http";

const PORT = 3195;
const API = "http://127.0.0.1:3196";
let down = false;

createServer(async (req, res) => {
  if (req.method === "POST" && (req.url === "/__down" || req.url === "/__up")) {
    down = req.url === "/__down";
    res.writeHead(204).end();
    return;
  }
  if (down) {
    res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"down"}');
    return;
  }
  try {
    const upstream = await fetch(`${API}${req.url}`, { method: req.method, headers: { accept: req.headers.accept ?? "*/*" } });
    res.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    res.writeHead(502).end();
  }
}).listen(PORT, "127.0.0.1");
