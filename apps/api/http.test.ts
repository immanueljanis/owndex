import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { createApiServer } from "./http.ts";

/** Starts the API server on a free port, runs `body` with its base URL, and closes the server after. */
async function withServer(body: (base: string, port: number) => Promise<void>): Promise<void> {
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await body(`http://127.0.0.1:${port}`, port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Sends a chunked POST with no Content-Length over a raw socket and resolves with the status and the body text. */
function chunkedPost(port: number, path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", "transfer-encoding": "chunked" } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    req.write("{");
    req.end("}");
  });
}

test("the API server keeps idle connections open and bounds only the time to receive a request", () => {
  const server = createApiServer();
  assert.equal(server.keepAliveTimeout, 0);
  assert.equal(server.requestTimeout, 200_000);
  assert.equal(server.timeout, 0);
});

test("the API server answers /health over a real socket", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });
});

test("the API server passes a POST with Content-Length and a chunked POST to the same route answer", async () => {
  await withServer(async (base, port) => {
    const sized = await fetch(`${base}/api/swap/order`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.240" }, body: "{}" });
    const chunked = await chunkedPost(port, "/api/swap/order");
    const sizedBody = await sized.json();
    assert.equal(sized.status, 400);
    assert.equal(sizedBody.error.code, "INVALID_INPUT");
    assert.notEqual(sizedBody.error.message, "Body is too large");
    assert.equal(chunked.status, sized.status);
    assert.deepEqual(JSON.parse(chunked.text), sizedBody);
  });
});

test("the API server answers a declared oversized body with the JSON error, not a dropped socket", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/ask`, { method: "POST", headers: { "x-forwarded-for": "198.51.100.241" }, body: "x".repeat(64 * 1024 + 1) });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: { code: "INVALID_INPUT", message: "Body is too large" } });
  });
});
