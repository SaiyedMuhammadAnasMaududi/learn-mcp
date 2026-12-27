/**
 * Read a secret, or stop. There is no fallback value on purpose: a default in
 * public code would let anyone forge what the secret is meant to protect.
 */
export function requireSecret(env: Env, name: "BETTER_AUTH_SECRET" | "CONFIRMATION_KEY"): string {
  const value = env[name];
  if (!value || value.length < 32 || value.startsWith("replace-with")) {
    throw new Error(`${name} is missing or too weak. Set a random value of at least 32 characters.`);
  }
  return value;
}
