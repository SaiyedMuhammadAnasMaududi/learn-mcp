// The two pages Better Auth's OAuth provider sends people to when Claude or
// ChatGPT connects: /sign-in (loginPage) and /consent (consentPage).
//
// Each page posts back to Better Auth with `oauth_query`: the signed query
// string Better Auth put on the page URL. That is how Better Auth knows which
// OAuth request to continue, and the signature stops anyone tampering with it.
// Better Auth answers with { url }, and the page follows it: to /consent after
// sign-in, then back to Claude or ChatGPT with the authorization code.

const STYLE = `
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; }
  main { width: min(360px, 92vw); padding: 28px; border: 1px solid #8884; border-radius: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p { margin: 0 0 16px; opacity: .8; font-size: 14px; }
  label { display: block; font-size: 13px; margin: 10px 0 4px; }
  input { width: 100%; box-sizing: border-box; padding: 9px 10px; border: 1px solid #8886; border-radius: 8px; font: inherit; }
  button { width: 100%; margin-top: 16px; padding: 10px; border: 0; border-radius: 8px; font: inherit; font-weight: 600; cursor: pointer; background: #2563eb; color: white; }
  button.secondary { background: transparent; color: inherit; border: 1px solid #8886; margin-top: 8px; }
  .error { color: #dc2626; font-size: 13px; min-height: 18px; margin-top: 10px; }
  .switch { margin-top: 14px; font-size: 13px; text-align: center; }
  .switch a { color: #2563eb; cursor: pointer; }
  ul { padding-left: 18px; font-size: 14px; }
`;

// Shared browser script: post JSON with the signed query and follow the answer.
const CONTINUE_SCRIPT = `
  const oauthQuery = location.search.slice(1);
  const errorBox = document.getElementById("error");
  async function continueOAuth(path, payload) {
    errorBox.textContent = "";
    try {
      const res = await fetch("/api/auth" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "include",
        body: JSON.stringify({ ...payload, oauth_query: oauthQuery }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong. Please try again.");
      if (data.url) { location.href = data.url; return; }
      throw new Error("Signed in, but the connection didn't continue. Close this window and connect again.");
    } catch (err) {
      errorBox.textContent = err.message;
    }
  }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${STYLE}</style></head>
<body><main>${body}</main><script>${CONTINUE_SCRIPT}${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // The page must never be framed (clickjacking) or cached (it carries a signed query).
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom",
    `<h1 id="title">Sign in to Stockroom</h1>
     <p>Connect Stockroom to your AI assistant.</p>
     <form id="form">
       <div id="nameRow" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
       <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password</label><input id="password" type="password" required minlength="8" autocomplete="current-password">
       <button id="submit" type="submit">Sign in</button>
       <div id="error" class="error" role="alert"></div>
     </form>
     <div class="switch"><a id="toggle">New here? Create an account</a></div>`,
    `
    let creating = false;
    document.getElementById("toggle").onclick = () => {
      creating = !creating;
      document.getElementById("nameRow").hidden = !creating;
      document.getElementById("name").required = creating;
      document.getElementById("title").textContent = creating ? "Create your Stockroom account" : "Sign in to Stockroom";
      document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
      document.getElementById("password").autocomplete = creating ? "new-password" : "current-password";
      document.getElementById("toggle").textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
    };
    async function createThenSignIn(email, password, name) {
      errorBox.textContent = "";
      const res = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password, name, oauth_query: oauthQuery }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { errorBox.textContent = data.message || "Could not create the account."; return; }
      if (data.url) { location.href = data.url; return; }
      continueOAuth("/sign-in/email", { email, password });
    }
    document.getElementById("form").onsubmit = (e) => {
      e.preventDefault();
      const email = document.getElementById("email").value;
      const password = document.getElementById("password").value;
      if (creating) {
        // Sign-up normally resumes the OAuth flow itself; if it ever doesn't,
        // sign in straight after with the same details.
        createThenSignIn(email, password, document.getElementById("name").value);
      } else {
        continueOAuth("/sign-in/email", { email, password });
      }
    };
    `,
  );
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export async function consentPage(url: URL, env: Env): Promise<Response> {
  // Anyone can register an app under any name, so show where the access really goes.
  const client = await env.AUTH_DB.prepare("SELECT name FROM oauthClient WHERE clientId = ?1")
    .bind(url.searchParams.get("client_id") ?? "")
    .first<{ name: string | null }>();
  const redirect = URL.parse(url.searchParams.get("redirect_uri") ?? "");
  const name = escapeHtml((client?.name ?? "Unknown app").slice(0, 80));
  const host = escapeHtml(redirect?.host || redirect?.protocol || "an unknown address");

  return page(
    "Allow access to Stockroom",
    `<h1>Allow access?</h1>
     <p>An app calling itself <b>${name}</b> wants to use Stockroom as you. We haven't verified that name.</p>
     <p>Access will be sent to <b>${host}</b>. Choose Deny if you don't recognise this address.</p>
     <ul id="scopes"></ul>
     <p>It will only reach your own company's data, and never more than your role allows.</p>
     <button id="allow" type="button">Allow</button>
     <button id="deny" type="button" class="secondary">Deny</button>
     <div id="error" class="error" role="alert"></div>`,
    `
    const params = new URLSearchParams(location.search);
    const labels = { openid: "Know who you are", profile: "See your name", email: "See your email address", offline_access: "Stay connected until you disconnect it", "sales:read": "See orders, customers, reports and policies", "sales:write": "Create orders, imports and reports", "company:admin": "Change company settings, approve reports and remove members, if you are an admin" };
    for (const s of (params.get("scope") || "").split(" ").filter(Boolean)) {
      const li = document.createElement("li");
      li.textContent = labels[s] || s;
      document.getElementById("scopes").appendChild(li);
    }
    document.getElementById("allow").onclick = () => continueOAuth("/oauth2/consent", { accept: true });
    document.getElementById("deny").onclick = () => continueOAuth("/oauth2/consent", { accept: false });
    `,
  );
}
