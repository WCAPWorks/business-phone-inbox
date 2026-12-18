import type { NextConfig } from "next";

// Twilio Voice JS SDK 2.x (bundled from npm). Signaling + insights only.
// no Twilio scripts are loaded from a CDN. Hosts from
// https://github.com/twilio/twilio-voice.js#content-security-policy
const twilioVoiceConnectSrc = [
  "https://eventgw.twilio.com",
  "https://media.twiliocdn.com",
  "https://sdk.twilio.com",
  "wss://voice-js.roaming.twilio.com",
  "wss://voice-js.ashburn.twilio.com",
  "wss://voice-js.umatilla.twilio.com",
  "wss://voice-js.sao-paulo.twilio.com",
  "wss://voice-js.frankfurt.twilio.com",
  "wss://voice-js.dublin.twilio.com",
  "wss://voice-js.sydney.twilio.com",
  "wss://voice-js.singapore.twilio.com",
  "wss://voice-js.tokyo.twilio.com",
].join(" ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // Browsers only honor HSTS over HTTPS, so this is a no-op on http dev origins.
  // No `preload` until the domain is explicitly enrolled in the HSTS preload list.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Referrer-Policy", value: "no-referrer" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
  },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  // Safe: the app serves no cross-origin embeds (no external fonts/scripts/iframes).
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
      `connect-src 'self' ${twilioVoiceConnectSrc}`,
      "media-src 'self' blob: mediastream:",
      // Next.js App Router emits inline scripts/styles for hydration, so prod keeps
      // 'unsafe-inline' until nonce-based CSP is plumbed through (removing it
      // breaks hydration). Compensating controls: no inline sinks in app code,
      // React escapes SMS bodies as text. connect-src is 'self' plus the Twilio
      // Voice signaling/insights hosts above, never a wildcard origin.
      // Avoid unsafe-eval.
      process.env.NODE_ENV === "production" ? "script-src 'self' 'unsafe-inline'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      // Safari upgrades localhost assets too; local HTTP development has no TLS.
      ...(process.env.NODE_ENV === "production" ? ["upgrade-insecure-requests"] : []),
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  devIndicators: false,
  allowedDevOrigins: ["127.0.0.1"],
  serverExternalPackages: ["@neondatabase/serverless", "@electric-sql/pglite", "twilio", "ws"],
  async headers() {
    // Security headers apply in every environment: dev keeps working (HSTS is
    // ignored over http, dev CSP allows unsafe-eval), and a misconfigured
    // NODE_ENV can never silently ship zero headers.
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
          { key: "Pragma", value: "no-cache" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
