import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const SCRIPT = fileURLToPath(new URL("./measure-detect.ts", import.meta.url));
const PNG = Buffer.from("89504e470d0a1a0a0000000d", "hex");

/**
 * Runs the script on one photo against a local server in place of the DeepSeek API, with `model` as DETECT_MODEL
 * (unset when undefined). Returns the printed output and the model of each request that the server got.
 * No request leaves the machine, and no model call is billed.
 */
async function measure(t: { after(fn: () => void): void }, model: string | undefined): Promise<{ stdout: string; models: string[] }> {
  const models: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      models.push(JSON.parse(Buffer.concat(chunks).toString("utf8")).model);
      const input = { brands: [{ product: null, via: null, brand: "Acme", parentCompany: null, ticker: null, item: null, itemPriceUsd: null, confidence: 0.2, box: null }] };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "x", content: [{ type: "tool_use", id: "toolu_1", name: "report_detection", input }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(join(tmpdir(), "owndex-measure-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "photo.png"), PNG);
  const env: NodeJS.ProcessEnv = { ...process.env, AI_API_KEY: "test-ai-key", AI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, DETECT_MODEL: model };
  for (const name of ["DATABASE_URL", "NODE_ENV", "AI_DAILY_CAP"]) delete env[name];
  if (model === undefined) delete env.DETECT_MODEL;
  const { stdout } = await promisify(execFile)(process.execPath, ["--conditions=react-server", SCRIPT, dir], { env });
  return { stdout, models };
}

test("measure-detect measures the model of DETECT_MODEL", async (t) => {
  const { stdout, models } = await measure(t, "test-vision-model");
  assert.deepEqual(models, ["test-vision-model"]);
  assert.match(stdout, /^photo\.png test-vision-model \d+ ms ticker=null match=null confidence=0\.2 brands=1\n$/);
});

test("measure-detect measures deepseek-flash when DETECT_MODEL is unset", async (t) => {
  const { stdout, models } = await measure(t, undefined);
  assert.deepEqual(models, ["deepseek-flash"]);
  assert.match(stdout, /^photo\.png deepseek-flash \d+ ms /);
});
