import { expect, it } from "vitest";
import { awsRegion, contentSecurityPolicy, securityHeaders } from "@/lib/security-headers";
import nextConfig from "@/next.config";

const env = {
  NEXT_PUBLIC_SPEAKUP_API_URL: "https://abc123.execute-api.us-east-2.amazonaws.com",
  NEXT_PUBLIC_COGNITO_USER_POOL_ID: "us-east-2_Example",
  NEXT_PUBLIC_COGNITO_DOMAIN: "speakup-dev-1a2b3c4d.auth.us-east-2.amazoncognito.com",
};

function directives(csp: string) {
  return Object.fromEntries(csp.split("; ").map((part) => {
    const [name, ...values] = part.split(" ");
    return [name, values];
  }));
}

it("allows only the origins the app actually calls", () => {
  const csp = directives(contentSecurityPolicy(env));
  expect(csp["connect-src"]).toEqual([
    "'self'",
    "https://abc123.execute-api.us-east-2.amazonaws.com",
    "https://cognito-idp.us-east-2.amazonaws.com",
    "https://speakup-dev-1a2b3c4d.auth.us-east-2.amazoncognito.com",
    "https://*.s3.us-east-2.amazonaws.com",
    "https://s3.us-east-2.amazonaws.com",
    "wss://transcribestreaming.us-east-2.amazonaws.com:8443",
  ]);
  expect(csp["frame-ancestors"]).toEqual(["'none'"]);
  expect(csp["object-src"]).toEqual(["'none'"]);
  expect(csp["base-uri"]).toEqual(["'self'"]);
  expect(csp["script-src"]).not.toContain("'unsafe-eval'");
  expect(csp["upgrade-insecure-requests"]).toEqual([]);
});

it("treats a relative development bridge as same-origin and ignores unsafe values", () => {
  const csp = contentSecurityPolicy({
    NEXT_PUBLIC_SPEAKUP_API_URL: "/api/speakup",
    NEXT_PUBLIC_COGNITO_USER_POOL_ID: "not a pool",
    NEXT_PUBLIC_COGNITO_DOMAIN: "evil.example; script-src *",
  }, true);
  expect(csp).not.toContain("/api/speakup");
  expect(csp).not.toContain("evil.example");
  expect(csp).toContain("'unsafe-eval'");
  expect(awsRegion({})).toBe("us-east-2");
});

it("sends hardening headers on every route in production", async () => {
  const headers = securityHeaders(env);
  const byName = Object.fromEntries(headers.map((h) => [h.key, h.value]));
  expect(byName["X-Content-Type-Options"]).toBe("nosniff");
  expect(byName["X-Frame-Options"]).toBe("DENY");
  expect(byName["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
  expect(byName["Permissions-Policy"]).toContain("microphone=(self)");
  expect(byName["Strict-Transport-Security"]).toContain("max-age=");
  expect(securityHeaders(env, true).some((h) => h.key === "Strict-Transport-Security")).toBe(false);

  const routes = await nextConfig.headers!();
  expect(routes[0].source).toBe("/:path*");
  expect(routes[0].headers.map((h) => h.key)).toContain("Content-Security-Policy");
  expect(nextConfig.poweredByHeader).toBe(false);
});
