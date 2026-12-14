import type { NextConfig } from "next";

/**
 * `agentRules` and `agentUpgrade` are off, so `next dev` writes no agent instruction files into the repository.
 */
const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
