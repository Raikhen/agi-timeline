import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    return [
      // Site-hosted event thumbnails. Their URLs carry a content hash
      // (?v=…, see lib/thumbs.ts), so a versioned one never changes.
      {
        source: "/event-thumbs/:file",
        has: [{ type: "query", key: "v" }],
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // The Map used to live at /canvas before it became the home page.
      { source: "/canvas", destination: "/", permanent: true },
    ];
  },
};

export default nextConfig;
