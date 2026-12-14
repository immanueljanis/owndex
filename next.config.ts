import type { NextConfig } from "next";

/**
 * The landing page is still static HTML in public/, served at `/` until it moves into the app router.
 * `agentRules` and `agentUpgrade` are off, so `next dev` writes no agent instruction files into the repository.
 */
const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  async rewrites() {
    return {
      beforeFiles: [{ source: "/", destination: "/landing.html" }],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
