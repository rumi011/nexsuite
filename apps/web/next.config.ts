import type { NextConfig } from "next";
const config: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/v1/auth/:path*",
        destination:
          "http://127.0.0.1:" +
          (process.env.API_PORT ?? "4000") +
          "/api/v1/auth/:path*",
      },
    ];
  },
};
export default config;
