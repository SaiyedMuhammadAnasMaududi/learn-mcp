import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import { MCP_SCOPES } from "./scopes.js";
import { requireSecret } from "./secrets.js";
import { logEvent } from "./telemetry.js";

const IDENTITY_SCOPES = ["openid", "profile", "email", "offline_access"];
/** Short, because a signed token can't be revoked before it expires. */
const ACCESS_TOKEN_SECONDS = 15 * 60;
const HOUR = 60 * 60;

/** Better Auth can put an email in a message and user records in the details: log neither. */
function safeLog(level: string, message: string): void {
  const text = String(message).replace(/\S+@\S+/g, "[email]");
  logEvent("log", "auth", { level, message: text });
}

export function createAuth(env: Env, baseUrl: string) {
  const db = new Kysely({
    dialect: new D1Dialect({ database: env.AUTH_DB }),
  });

  return betterAuth({
    baseURL: baseUrl,
    secret: requireSecret(env, "BETTER_AUTH_SECRET"),
    database: {
      db,
      type: "sqlite",
    },
    logger: { level: "warn", log: safeLog },
    // Counted per IP address, in D1 because Workers don't share memory.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: HOUR, max: 10 },
      },
    },
    // Set by Cloudflare itself, so a caller can't fake another address.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    emailAndPassword: {
      enabled: true,
    },
    hooks: {
      // Better Auth's own company endpoints would skip our rules: an admin could set
      // their company's tier, or remove people without confirming. Our tools do this work.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path.startsWith("/organization")) throw new APIError("NOT_FOUND");
      }),
    },
    plugins: [
      organization(),
      // Replace the token signing key every 90 days. access-token.ts drops old ones a day later.
      jwt({ jwks: { rotationInterval: 90 * 24 * HOUR, gracePeriod: 24 * HOUR } }),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Claude and ChatGPT register themselves (DCR), so they can never be pre-linked
        // to this /mcp resource. The issued token is still bound to it.
        enforcePerClientResources: false,
        // Claude and ChatGPT call these from shared addresses, so not too tight.
        rateLimit: {
          register: { window: HOUR, max: 30 },
          token: { window: 60, max: 60 },
        },
        scopes: [...IDENTITY_SCOPES, ...MCP_SCOPES],
        resources: [
          {
            identifier: `${baseUrl}/mcp`,
            name: "Stockroom MCP server",
            accessTokenTtl: ACCESS_TOKEN_SECONDS,
            allowedScopes: [...IDENTITY_SCOPES, ...MCP_SCOPES],
          },
        ],
        // createAuth runs per request on Workers: remember the seeded resource per isolate.
        resourceSeedScope: "process",
        // Bind each consent, and every token it produces, to one company.
        postLogin: {
          page: "/consent",
          shouldRedirect: () => false,
          consentReferenceId: async ({ user }) => {
            const member = await env.AUTH_DB.prepare(
              "SELECT organizationId FROM member WHERE userId = ?1 ORDER BY createdAt ASC LIMIT 1",
            )
              .bind(user.id)
              .first<{ organizationId: string }>();
            return member?.organizationId;
          },
        },
        customAccessTokenClaims: ({ referenceId }): Record<string, string> =>
          referenceId ? { org_id: referenceId } : {},
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const orgId = crypto.randomUUID();
            const memberId = crypto.randomUUID();
            const now = new Date().toISOString();
            const slug = `personal-${user.id.slice(0, 8)}-${Date.now()}`;

            await env.AUTH_DB.batch([
              env.AUTH_DB.prepare(
                "INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?2, ?3, ?4)",
              ).bind(orgId, `${user.name}'s Company`, slug, now),
              env.AUTH_DB.prepare(
                "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
              ).bind(memberId, orgId, user.id, "admin", now),
            ]);
          },
        },
      },
    },
  });
}
