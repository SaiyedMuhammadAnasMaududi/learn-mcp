declare global {
  interface Env {
    /** Set only by vitest.config.ts: accept unhashed test tokens. */
    TEST_RAW_TOKENS?: string;
    BETTER_AUTH_SECRET?: string;
  }
}

declare module "*.sql?raw" {
  const content: string;
  export default content;
}

export {};
