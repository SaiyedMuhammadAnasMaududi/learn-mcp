// npm run evals:check: is everything ready? Free, because it never calls the model.
import { need, setting } from "./settings.ts";
import { listTools, signIn } from "./server.ts";

const server = need("EVAL_SERVER_URL").replace(/\/$/, "");
const token = await signIn(server, need("EVAL_USER_EMAIL"), need("EVAL_USER_PASSWORD"));
console.log(`Signed in to ${server}. It has ${(await listTools(server, token)).length} tools.`);
console.log(setting("ANTHROPIC_API_KEY") ? "An API key is set." : "No API key yet: npm run evals needs one.");
