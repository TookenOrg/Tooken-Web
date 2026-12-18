import type { NextConfig } from "next";

const backendUrl = (
  process.env.BACKEND_URL ?? "http://localhost:8080/api/v1"
).replace(/\/$/, "");

const nextConfig: NextConfig = {
  reactCompiler: true,

  // Client-facing configuration is exposed without the NEXT_PUBLIC_ prefix
  // and inlined into the browser bundle at build time (matching DEMO_MODE).
  env: {
    DEMO_MODE: process.env.DEMO_MODE ?? "false",
    CHAIN_ID: process.env.CHAIN_ID ?? "",
    WALLETCONNECT_PROJECT_ID: process.env.WALLETCONNECT_PROJECT_ID ?? "",
    DVP_ESCROW_ADDRESS: process.env.DVP_ESCROW_ADDRESS ?? "",
    BASE_RPC_URL: process.env.BASE_RPC_URL ?? "",
    BASE_SEPOLIA_RPC_URL: process.env.BASE_SEPOLIA_RPC_URL ?? "",
    LOCAL_RPC_URL: process.env.LOCAL_RPC_URL ?? "",
  },

  // On-chain wallet rotation, relayer deposits, delivery retries and refunds
  // wait for block mining on Base before responding (up to 120s).
  experimental: {
    proxyTimeout: 130_000,
  },

  // The browser only talks to this origin: requests are forwarded to the API
  // server-side, so CORS never applies (the Idempotency-Key header included).
  async rewrites() {
    return [
      { source: "/api/backend/:path*", destination: `${backendUrl}/:path*` },
    ];
  },

  images: {
    remotePatterns: [{ protocol: "https", hostname: "**" }],
  },
};

export default nextConfig;
