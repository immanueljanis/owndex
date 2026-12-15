import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

/**
 * `agentRules` and `agentUpgrade` are off, so `next dev` writes no agent instruction files into the repository.
 * `proxyTimeout` is 300 seconds because the proxy to the API service must outlast the slowest API call:
 * company news sends one model request of up to 90 seconds, after its CoinGecko reads and budget checks.
 * `proxyClientMaxBodySize` is 2.2 MB because `apps/web/proxy.ts` makes Next keep each `/api` request body in memory before the route runs.
 * It is just above the largest body that a route accepts (2,100,000 bytes for `/api/detect`), so a larger upload is cut there and the route refuses it.
 * `env` writes the build value of `NEXT_PUBLIC_PRIVY_APP_ID` into the client and the server bundles, also when it is empty, so both sides render the same state.
 * It is a build argument: a value set only when the server starts has no effect.
 */
const nextConfig: NextConfig = {
  agentRules: false,
  env: { NEXT_PUBLIC_PRIVY_APP_ID: process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "" },
  experimental: { agentUpgrade: false, proxyTimeout: 300_000, proxyClientMaxBodySize: "2.2mb" },
  transpilePackages: ["@owndex/core"],
  turbopack: { root: fileURLToPath(new URL("../../", import.meta.url)) },
};

export default nextConfig;
