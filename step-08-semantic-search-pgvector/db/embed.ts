import { neon } from "@neondatabase/serverless";
import { createWorkersAiEmbedder } from "../src/embeddings.js";

console.log(
  "Run `npx wrangler dev` and call `add_policy_document` as an admin, or pass DATABASE_URL + Workers AI binding to index initial policies.",
);
void neon;
void createWorkersAiEmbedder;
