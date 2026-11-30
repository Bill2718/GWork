import { createHash } from "node:crypto";
import { createServer } from "node:http";

function embed(text) {
  const items = text.normalize("NFKC").toLowerCase().match(/[a-z0-9_-]+|\p{Script=Han}/gu) ?? [];
  const vector = Array(1536).fill(0);
  for (const item of items) {
    const position = createHash("sha256").update(item).digest().readUInt16LE() % vector.length;
    vector[position] += 1;
  }
  const norm = Math.hypot(...vector);
  if (norm === 0) vector[0] = 1;
  return norm === 0 ? vector : vector.map((value) => value / norm);
}

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/api/tags") {
    response.writeHead(200, { "content-type": "application/json" }).end('{"models":[]}');
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/embeddings" ||
      request.headers.authorization !== "Bearer gwork-embedding-fixture") {
    response.writeHead(404).end();
    return;
  }
  try {
    const parts = [];
    let length = 0;
    for await (const part of request) {
      length += part.length;
      if (length > 65_536) {
        response.writeHead(413).end();
        return;
      }
      parts.push(part);
    }
    const { model, input } = JSON.parse(Buffer.concat(parts).toString("utf8"));
    const texts = Array.isArray(input) ? input : [input];
    if (model !== "gwork-synthetic-embedding" || texts.length > 32 ||
        !texts.every((value) => typeof value === "string")) {
      response.writeHead(400).end();
      return;
    }
    const data = texts.map((text, index) => ({ object: "embedding", embedding: embed(text), index }));
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      object: "list", model, data, usage: { prompt_tokens: 1, total_tokens: 1 },
    }));
  } catch {
    if (!response.headersSent) response.writeHead(400).end();
    else if (!response.writableEnded) response.destroy();
  }
}).listen(9200, "0.0.0.0");
