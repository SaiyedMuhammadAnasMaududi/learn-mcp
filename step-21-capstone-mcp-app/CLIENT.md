# Client file: Stockroom Inventory (`CLIENT.md`)

Fill in every line marked **(you)** from your real conversations; the rest is drafted from what was built.

## Discovery notes

- **Client:** **(you)** name of the distributor you spoke to, their role, date.
- **Who they are:** a small wholesale food distributor, one warehouse, 200 to 2,000 SKUs, stock kept in spreadsheets.
- **The pain:** stock-outs of fast movers (rice, oil) found only when a customer orders; purchase orders made on WhatsApp with no approval trail; nobody knows the value of stock on hand.
- **What "done" looks like for them:** every Monday a manager asks "what's running low?", gets a table, turns it into POs in a few messages, approves them, and stock updates when the delivery arrives.
- **Constraints:** staff use Claude or ChatGPT already; no new app to install; each distributor's data must stay private; payment details never in chat.
- **(you)** anything they said that changed the plan.

## Proposal

| Week | Deliverable |
| --- | --- |
| 1 | Import their product list and suppliers; stock table and low-stock view live in Claude and ChatGPT |
| 2 | Purchase orders: draft over chat, manager approval with confirmation, receiving updates stock |
| 3 | Inventory dashboard, weekly reorder-review skill with their own reorder rules, staff accounts and roles |
| 4 | Acceptance test with their manager, go-live, handover notes |

**Out of scope for v1:** accounting integration, multiple warehouses, supplier portal, barcode scanning.

## Price

- **Service:** weekly AI-assisted replenishment review: **$250 per warehouse per month** (or $25 per approved replenishment batch), plus a one-off setup fee of **(you)**.
- **What it costs to run (per client at pilot size):** Cloudflare Workers, KV, D1, Durable Objects and Hyperdrive fit in Workers Free; Workers Paid is $5/month once a client outgrows the free daily limits. Neon Free covers one small branch (1 GB storage per project); beyond that, Neon's paid plans apply (see neon.com/pricing). So the running cost is $0 to roughly $5 plus Neon per client, and the price is set by the value (stock-outs avoided, manager time saved), not by hosting.

## Demo feedback

- **(you)** date and who watched the demo.
- **(you)** what they liked, what confused them, what they asked for.
- **(you)** what you changed because of it (this is also the "one change you made" in your defence video).

## Acceptance tests

| # | Test | Expected | Result |
| --- | --- | --- | --- |
| 1 | Manager asks "what's running low?" | Stock table with low items in red | **(you)** |
| 2 | Staff drafts a PO over three messages and submits it | PO created, pending approval | **(you)** |
| 3 | Staff tries to approve it | Refused (managers only) | **(you)** |
| 4 | Manager approves it | Asked to confirm first, then approved | **(you)** |
| 5 | Delivery arrives, staff receives the PO | Stock on hand goes up by each line | **(you)** |
| 6 | A user from another company asks for this company's PO by ID | "Not found" | **(you)** |
| 7 | Sale of more units than in stock | Refused with the current count | **(you)** |
