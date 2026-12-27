import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "@electric-sql/pglite", "redis", "@solana/web3.js"],
};

export default nextConfig;
