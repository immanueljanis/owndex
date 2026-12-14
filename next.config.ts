import type { NextConfig } from "next";

/**
 * `agentRules` and `agentUpgrade` are off, so `next dev` writes no agent instruction files into the repository.
 * `proxyTimeout` is 300 seconds because the proxy to the API service must outlast the slowest API call:
 * company news can send two model requests of up to 90 seconds each, after its CoinGecko reads and budget checks.
 * `proxyClientMaxBodySize` is 2.2 MB because `proxy.ts` makes Next keep each `/api` request body in memory before the route runs.
 * It is just above the largest body that a route accepts (2,100,000 bytes for `/api/detect`), so a larger upload is cut there and the route refuses it.
 */
const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false, proxyTimeout: 300_000, proxyClientMaxBodySize: "2.2mb" },
};

export default nextConfig;
