/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || (process.env.NODE_ENV === "development" ? ".next-dev" : ".next"),
  async rewrites() {
    return [
      { source: "/", destination: "/landing/index.html" },
      { source: "/_api/:path*", destination: `${process.env.SMARTQR_API_ORIGIN || "http://localhost:4000"}/:path*` }
    ];
  }
};

export default nextConfig;
