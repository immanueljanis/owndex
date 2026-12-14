import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The web interface is static HTML in public/. These rewrites serve it at clean paths.
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/", destination: "/landing.html" },
        { source: "/app", destination: "/app.html" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
