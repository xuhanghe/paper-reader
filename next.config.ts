import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A self-contained server for the desktop app: `next build` also writes
  // .next/standalone, which the app ships and runs with its own Node
  output: "standalone",
  // Safari has repeatedly kept serving an old chunk after the file changed —
  // the URL of a dev chunk does not change with its contents, and Safari's
  // disk cache does not always revalidate a `no-cache` response. `no-store`
  // keeps every dev chunk out of the disk cache altogether. Production
  // chunks carry a content hash in their URL and are left alone.
  async headers() {
    if (process.env.NODE_ENV === "production") return [];
    return [{ source: "/_next/static/:path*", headers: [{ key: "Cache-Control", value: "no-store, must-revalidate" }] }];
  },
  devIndicators: false,
  experimental: {
    // proxy.ts runs in front of every request, and with a proxy Next keeps
    // only the first 10 MB of a request body unless told otherwise — silently,
    // the route then reads a cut-off body. A local paper is sent to the
    // sessions route whole, as a data URL, and a scanned book is larger than
    // that.
    proxyClientMaxBodySize: "512mb",
  },
  turbopack: {
    resolveAlias: {
      canvas: "./empty-module.ts",
    },
  },
};

export default nextConfig;
