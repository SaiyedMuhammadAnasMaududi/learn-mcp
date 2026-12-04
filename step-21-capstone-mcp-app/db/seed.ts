// Seed demo inventory for ONE company, so the demo and screenshots have data.
// Safe to run twice (ON CONFLICT DO NOTHING).
//
// Find your company ID after signing in once from Claude or ChatGPT:
//   npx wrangler d1 execute learn-mcp-auth --remote --command "SELECT id, name FROM organization"
// Then:
//   DATABASE_URL=<owner connection string of the capstone branch> ORG_ID=<id> npm run db:seed
import { Client } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const orgId = process.env.ORG_ID;
if (!databaseUrl || !orgId) {
  console.error("Set DATABASE_URL and ORG_ID.");
  process.exit(1);
}

const suppliers = [
  ["sup-1", "Karachi Grain Traders", 3],
  ["sup-2", "Lahore Oil Mills", 5],
  ["sup-3", "Indus Spice House", 7],
] as const;

// id, supplier, sku, name, on_hand, reorder_point, unit_cost_cents
const products = [
  ["prod-rice", "sup-1", "RICE-25KG", "Basmati rice 25 kg", 8, 20, 650000],
  ["prod-flour", "sup-1", "FLOUR-10KG", "Chakki atta 10 kg", 45, 30, 180000],
  ["prod-oil", "sup-2", "OIL-5L", "Cooking oil 5 L", 12, 25, 290000],
  ["prod-ghee", "sup-2", "GHEE-2.5KG", "Banaspati ghee 2.5 kg", 40, 15, 160000],
  ["prod-chilli", "sup-3", "CHILLI-1KG", "Red chilli powder 1 kg", 5, 10, 95000],
  ["prod-salt", "sup-3", "SALT-800G", "Iodised salt 800 g", 120, 40, 6000],
] as const;

const client = new Client({ connectionString: databaseUrl });
await client.connect();
try {
  await client.query("BEGIN");
  for (const [id, name, lead] of suppliers) {
    await client.query(
      "INSERT INTO suppliers (org_id, id, name, lead_time_days) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [orgId, id, name, lead],
    );
  }
  for (const [id, sup, sku, name, onHand, reorder, cost] of products) {
    await client.query(
      `INSERT INTO inventory_products (org_id, id, supplier_id, sku, name, on_hand, reorder_point, unit_cost_cents)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
      [orgId, id, sup, sku, name, onHand, reorder, cost],
    );
  }
  await client.query("COMMIT");
  console.log(`Seeded ${suppliers.length} suppliers and ${products.length} products for ${orgId}.`);
} catch (err) {
  await client.query("ROLLBACK");
  throw err;
} finally {
  await client.end();
}
