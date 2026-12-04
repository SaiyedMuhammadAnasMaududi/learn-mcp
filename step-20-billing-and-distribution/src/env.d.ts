declare global {
  interface Env {
    /** Set only by vitest.config.ts: accept unhashed test tokens. */
    TEST_RAW_TOKENS?: string;
    BETTER_AUTH_SECRET?: string;
    DATABASE_URL?: string;
    ENTERPRISE_DATABASE_URL?: string;
    STRIPE_WEBHOOK_SECRET?: string;
    /** Stripe TEST-mode secret key (sk_test_...). Live keys are refused. */
    STRIPE_SECRET_KEY?: string;
  }
}

export {};
