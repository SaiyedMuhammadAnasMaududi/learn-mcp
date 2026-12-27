import type { UserState } from "./user-state";

declare global {
  namespace Cloudflare {
    interface Env {
      /** cf types a named binding without its class, so name the class here. */
      USER_STATE: DurableObjectNamespace<UserState>;
    }
  }
}
