/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || (process.env.NODE_ENV === "development" ? ".next-dev" : ".next"),
  async rewrites() {
    return [
      { source: "/", destination: "/landing/index.html" },
      { source: "/backend/:path*", destination: `${process.env.SMARTQR_API_ORIGIN || "http://127.0.0.1:4000"}/:path*` }
    ];
  }
};

export default nextConfig;
