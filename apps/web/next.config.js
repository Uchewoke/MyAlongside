const path = require("path");

/**
 * Video calls are embedded from the configured VIDEO_PROVIDER. List its
 * origin(s) here at build time so the browser allows the frame and grants it
 * camera/microphone, e.g.
 *   Daily: NEXT_PUBLIC_VIDEO_ORIGINS=https://myalongside.daily.co
 *   JaaS:  NEXT_PUBLIC_VIDEO_ORIGINS=https://8x8.vc
 * Defaults to the dev-only public Jitsi used by VIDEO_PROVIDER=mock.
 */
const videoOrigins = (process.env.NEXT_PUBLIC_VIDEO_ORIGINS || "https://meet.jit.si")
  .split(",")
  .map((o) => o.trim())
  .filter((o) => /^https:\/\/[a-z0-9.-]+$/i.test(o));
const videoAllow = videoOrigins.map((o) => `"${o}"`).join(" ");

/**
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  turbopack: {
    root: path.resolve(__dirname, "../.."),
  },
  // Keep tracing scoped to this monorepo root.
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  images: {
    dangerouslyAllowSVG: true,
    contentDispositionType: "attachment",
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
    remotePatterns: [
      {
        protocol: "https",
        hostname: "api.dicebear.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
        pathname: "/**",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: `camera=(self ${videoAllow}), microphone=(self ${videoAllow}), display-capture=(self ${videoAllow}), geolocation=()`,
          },
          {
            key: "Content-Security-Policy",
            value: `frame-src 'self' ${videoOrigins.join(" ")} https://www.youtube-nocookie.com;`,
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
