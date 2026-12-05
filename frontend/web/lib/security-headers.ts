// Response security headers for every route, built from public build-time
// configuration only. Next.js renders these pages statically, so the CSP uses
// the documented "without nonces" form ('unsafe-inline' scripts for Next's
// inline bootstrap); every other directive is an explicit allowlist.

type PublicEnv = {
  NEXT_PUBLIC_SPEAKUP_API_URL?: string;
  NEXT_PUBLIC_COGNITO_USER_POOL_ID?: string;
  NEXT_PUBLIC_COGNITO_DOMAIN?: string;
};

const REGION_PATTERN = /^[a-z]{2}(?:-gov)?-[a-z]+-\d$/;

function originOf(value: string | undefined): string | null {
  if (!value || !/^https:\/\//.test(value)) return null; // relative bridge URLs are 'self'
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function awsRegion(env: PublicEnv): string {
  const region = (env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? "").split("_")[0];
  return REGION_PATTERN.test(region) ? region : "us-east-2";
}

export function contentSecurityPolicy(env: PublicEnv, isDev = false): string {
  const region = awsRegion(env);
  const s3 = [`https://*.s3.${region}.amazonaws.com`, `https://s3.${region}.amazonaws.com`];
  const domain = env.NEXT_PUBLIC_COGNITO_DOMAIN && /^[a-z0-9.-]+$/.test(env.NEXT_PUBLIC_COGNITO_DOMAIN)
    ? `https://${env.NEXT_PUBLIC_COGNITO_DOMAIN}`
    : null;
  const connect = [
    "'self'",
    originOf(env.NEXT_PUBLIC_SPEAKUP_API_URL),
    `https://cognito-idp.${region}.amazonaws.com`,
    domain,
    ...s3,
    `wss://transcribestreaming.${region}.amazonaws.com:8443`,
    ...(isDev ? ["ws:"] : []),
  ].filter(Boolean);
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    "media-src": ["'self'", "blob:", "data:", ...s3],
    "connect-src": connect as string[],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'", ...(domain ? [domain] : [])],
    "frame-ancestors": ["'none'"],
    ...(isDev ? {} : { "upgrade-insecure-requests": [] }),
  };
  return Object.entries(directives)
    .map(([name, values]) => [name, ...values].join(" "))
    .join("; ");
}

export function securityHeaders(env: PublicEnv, isDev = false): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env, isDev) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    // The OAuth callback carries a one-time code in its query string.
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "microphone=(self), camera=(), geolocation=(), payment=(), usb=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
  ];
}
