/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",
  basePath: process.env.NEXT_BASE_PATH || "",
  async rewrites() {
    return [{ source: "/backend/:path*", destination: `${process.env.SMARTQR_API_ORIGIN || "http://127.0.0.1:4000"}/:path*` }];
  }
};

export default nextConfig;
