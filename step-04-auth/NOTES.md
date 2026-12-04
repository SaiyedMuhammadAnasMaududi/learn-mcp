Live `/mcp` URL: https://learn-mcp-step-04.anas-fde.workers.dev/mcp

> **Done when:** Unauthenticated requests to `/mcp` return `401` with `WWW-Authenticate` discovery metadata, Better Auth + D1 issues OAuth tokens with `organization` membership, notes are isolated by `org:<orgId>:user:<userId>:note:<noteId>`, and `list_company_members` blocks non-admins.

## D1 & Secrets Setup

```bash
cd step-04-auth
npx wrangler d1 create learn-mcp-auth
# Paste the returned database_id into wrangler.jsonc
npx wrangler d1 migrations apply learn-mcp-auth --local
npx wrangler d1 migrations apply learn-mcp-auth --remote
npx wrangler secret put BETTER_AUTH_SECRET
```

## Client Registration & Discovery

- **Client ID Metadata Documents** are preferred by the MCP `2026-07-28` spec; Better Auth's `@better-auth/oauth-provider` also keeps Dynamic Client Registration enabled as a fallback for clients that still use it.
- `/.well-known/oauth-protected-resource` advertises `resource` (`<origin>/mcp`) and `authorization_servers` (`[<origin>]`).
- Every `/mcp` request re-checks the user's membership and role in D1 `member` rather than trusting stale claims.

## SSO vs. Enterprise-Managed Authorization

- **Company SSO (`@better-auth/sso`)**: Staff sign in interactively with their company's OIDC/SAML identity provider during OAuth; Better Auth authenticates them and issues our server's token, while our `member` table still controls their role.
- **Enterprise-Managed Authorization (ID-JAG)**: An admin authorizes the MCP server once in their IdP (e.g. Okta). The IdP issues an ID-JAG token that our auth server validates against the IdP's JWKS, issuer, audience, and expiry, maps to a user/company, and exchanges for our access token without a per-user consent screen.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 2 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-04.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Fixed in review (sign-in from Claude and ChatGPT, steps 04 to 21):** (1) `/sign-in` and `/consent` were placeholder pages, so nobody could sign in; they are now real pages (`src/oauth-pages.ts`) that send Better Auth's signed `oauth_query` back. (2) The protected-resource metadata named the origin as the authorization server while Better Auth's issuer is `<origin>/api/auth`; they now match. (3) Clients that register themselves can't be pre-linked to `/mcp`, so `enforcePerClientResources` is off (the resource must still be registered). (4) The server looked tokens up in plain text, but Better Auth stores them hashed and issues signed JWTs for a resource; `src/access-token.ts` now verifies both, including that the JWT audience is this server's `/mcp`. (5) All workers on the shared D1 now use one `BETTER_AUTH_SECRET`, so the signing key can be decrypted. Checked end to end (register, sign in, consent, token, `tools/list`) on every step from 04 to 21.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing signing in and using your own notes.
  - Screenshots added 2026-12-04: Both sign in with OAuth, create a note, list notes and call `list_company_members`. The Claude screenshot was taken before the JSON-text fix, so Claude reports "Found 1 note(s)" without details.
- [ ] Record the project defence (up to five minutes) and paste its link here: **Defence video:** (link)
- [ ] Commit this step in GitHub Desktop, tag `step-04-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
