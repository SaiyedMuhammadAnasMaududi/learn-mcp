import type { UserState } from "./user-state";

declare global {
  namespace Cloudflare {
    interface Env {
      /** cf types a named binding without its class, so name the class here. */
      USER_STATE: DurableObjectNamespace<UserState>;
    }
  }
  interface Env {
    /** Set only by vitest.config.ts: accept unhashed test tokens. */
    TEST_RAW_TOKENS?: string;
    DATABASE_URL?: string;
    ENTERPRISE_DATABASE_URL?: string;
  }
}
