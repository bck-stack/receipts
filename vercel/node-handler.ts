/**
 * Bridges Vercel's Node.js function signature (IncomingMessage / ServerResponse) to the
 * web-standard `fetch(Request) -> Response` handler the Worker already exposes.
 * Response bodies are streamed chunk by chunk.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

export type FetchHandler = (request: Request) => Promise<Response>;

export function toRequest(req: IncomingMessage, body?: Buffer): Request {
  const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost");
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else headers.set(key, value);
  }
  // The rate limiter keys on `cf-connecting-ip`. Vercel sets `x-real-ip` itself, so it is
  // copied over every time and a client cannot pick its own key by sending the header.
  headers.delete("cf-connecting-ip");
  const realIp = String(req.headers["x-real-ip"] || "").trim();
  if (realIp) headers.set("cf-connecting-ip", realIp);
  const method = req.method || "GET";
  return new Request(`${proto}://${host}${req.url || "/"}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" || !body ? undefined : body,
  });
}

export async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

export async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(value);
  }
  res.end();
}

export function toNodeHandler(handler: FetchHandler) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method || "GET";
    const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
    await writeResponse(res, await handler(toRequest(req, body)));
  };
}
