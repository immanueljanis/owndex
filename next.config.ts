import type { NextConfig } from "next";

/**
 * `agentRules` and `agentUpgrade` are off, so `next dev` writes no agent instruction files into the repository.
 * `proxyTimeout` is 200 seconds because the proxy to the API service must outlast the slowest API call:
 * company news can send two Claude requests of up to 90 seconds each.
 * `proxyClientMaxBodySize` is 2.2 MB because `proxy.ts` makes Next keep each `/api` request body in memory before the route runs.
 * It is just above the largest body that a route accepts (2,100,000 bytes for `/api/detect`), so a larger upload is cut there and the route refuses it.
 */
const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false, proxyTimeout: 200_000, proxyClientMaxBodySize: "2.2mb" },
};

export default nextConfig;
