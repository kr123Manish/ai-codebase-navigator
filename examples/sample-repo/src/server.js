import { createServer } from "node:http";
import { handleRequest } from "./router.js";

const port = Number(process.env.PORT ?? 4000);

createServer((req, res) => {
  const { status, body } = handleRequest(req.method ?? "GET", req.url ?? "/");
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}).listen(port, () => console.log(`invoice-service on http://localhost:${port}`));
