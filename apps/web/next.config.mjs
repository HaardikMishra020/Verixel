/**
 * The browser talks only to this app; /api/* is proxied to the API so the session cookie is
 * first-party. On preview, Caddy routes /api the same way.
 * @type {import('next').NextConfig}
 */
export default {
  output: "standalone",
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${process.env.API_URL ?? "http://localhost:4000"}/:path*` }];
  },
};
