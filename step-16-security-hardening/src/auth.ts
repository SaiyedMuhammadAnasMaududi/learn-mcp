import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";

export function createAuth(env: Env, baseUrl: string) {
  const db = new Kysely({
    dialect: new D1Dialect({ database: env.AUTH_DB }),
  });

  return betterAuth({
    baseURL: baseUrl,
    secret: env.BETTER_AUTH_SECRET || "dev-only-change-me-32-chars-min!!",
    database: {
      db,
      type: "sqlite",
    },
    emailAndPassword: {
      enabled: true,
    },
    plugins: [
      organization(),
      jwt(),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Claude and ChatGPT register themselves (DCR), so they can never be pre-linked
        // to this /mcp resource. The resource must still be registered in oauthResource,
        // and the issued token is still bound to it.
        enforcePerClientResources: false,
        scopes: ["openid", "profile", "email", "offline_access"],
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
