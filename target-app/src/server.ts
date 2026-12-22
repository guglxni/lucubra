import { createServer } from "node:http";
import { handle } from "./routes.ts";

const port = Number(process.env.PORT ?? 3000);
createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const reply = handle(req.method ?? "GET", url.pathname, Object.fromEntries(url.searchParams));
  res.writeHead(reply.status, { "content-type": "application/json" });
  res.end(JSON.stringify(reply.body));
}).listen(port, () => console.log(`target-app on :${port}`));
