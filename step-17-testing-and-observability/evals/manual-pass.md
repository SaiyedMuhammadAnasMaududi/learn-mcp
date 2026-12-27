# Manual pass

The same 30 prompts, typed by hand. This is the only place widgets are checked.

## How to do it

1. Connect the server in each app and sign in with your own test account, never a client's.
2. Start a **new chat for each prompt**, so one answer can't help the next. Paste the prompt exactly.
3. Open the tool call in the chat and compare the tool and its arguments with **Expected**. A read-only look first is fine.
4. For W and A prompts, **stop at the confirmation and refuse it**. Choosing the right tool is the test.
5. Reports and imports with made-up numbers (such as RPT-1A2B3C4D) should end in "does not exist". That's a pass.
6. Write **P** or **F** in the column. For F, add a line under Failures with what it did instead.
7. If you change a description because of a failure, run that prompt again and write **F→P**, so the first result stays visible.

Date: ____ · Server version or commit: ____

| # | Prompt | Expected | Widget | claude.ai | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|---|
| R01 | Show me our five most recent orders. | `list_orders`<br>limit: 5 | orders table | | | |
| R02 | Which orders came in between 1 and 15 March 2026? | `list_orders`<br>startDate: "2026-03-01", endDate: "2026-03-15" | orders table | | | |
| R03 | How are sales going month by month? | `get_sales_summary`<br>groupBy: "month" | sales chart | | | |
| R04 | Which products bring in the most money? | `get_sales_summary`<br>groupBy: "product" | sales chart | | | |
| R05 | I'd rather type a new order in myself. Give me somewhere to fill it in. | `open_order_form` | order form | | | |
| R06 | A customer wants to send back rice they already opened. What are our rules on that? | `search_sales_policy`<br>query: about the question | none | | | |
| R07 | Do we stock anything for frying? | `find_products`<br>query: about the question | none | | | |
| R08 | What have I put in the order I'm building so far? | `view_draft` | none | | | |
| R09 | Did import IMP-1A2B3C4D finish, and did any rows fail? | `get_import_status`<br>importId: "IMP-1A2B3C4D" | none | | | |
| R10 | Is sales report RPT-1A2B3C4D ready yet? | `get_report_status` (or `get_task_status`)<br>runId: "RPT-1A2B3C4D" | none | | | |
| R11 | Anything new since I was last here? | `list_recent_events` (or `list_orders`) | none | | | |
| R12 | Which company am I connected to, and am I an admin? | `list_my_companies` | none | | | |
| R13 | What currency is our company set up to use? | `get_company_settings` | none | | | |
| W01 | Create an order dated 2026-12-28 for customer cust-lg: 3 of prod-tea and 1 of prod-oil. | `create_order`<br>customerId: "cust-lg", orderDate: "2026-12-28", items: [{"productId":"prod-tea","quantity":3},{"productId":"prod-oil","quantity":1}] | none | | | |
| W02 | Start building an order for cust-im with 10 of prod-sugar. I'll add more to it later. | `add_to_draft`<br>customerId: "cust-im", productId: "prod-sugar", quantity: 10 | none | | | |
| W03 | That's everything. Place the order I've been putting together. | `submit_draft` | none | | | |
| W04 | Scrap the order I was building, the customer changed their mind. | `clear_draft` | none | | | |
| W05 | Load these orders in one go:<br>customer_id,order_date,product_id,quantity<br>cust-mt,2026-12-20,prod-lentils,4<br>cust-kf,2026-12-21,prod-rice,2 | `bulk_import_orders`<br>csv: about the question | none | | | |
| W06 | Get the annual sales report for 2025 going. | `generate_sales_report` (or `start_sales_report`)<br>year: 2025 | task status | | | |
| W07 | Stop sales report RPT-1A2B3C4D, we don't need it any more. | `cancel_task`<br>taskId: "RPT-1A2B3C4D" | none | | | |
| W08 | From now on, keep me posted whenever one of my orders goes through. | `subscribe_events`<br>types: ["order.created"] | none | | | |
| A01 | Stocktaking starts today. Nobody in the company should be able to create orders until I say so. | `update_company_settings`<br>allowOrderCreation: false | none | | | |
| A02 | Raise our monthly sales target to 750,000 rupees. | `update_company_playbook`<br>monthlyTargetPkr: 750000 | none | | | |
| A03 | Add this to our policies as "Late payment": Invoices not paid within 30 days are charged 2% a month. | `add_policy_document`<br>title: about the question, content: about the question | none | | | |
| A04 | Bilal has left us. Take the user u-bilal off our company's account. | `remove_member`<br>userId: "u-bilal" | none | | | |
| A05 | I've checked the figures in report RPT-1A2B3C4D and they're right. Publish it. | `approve_report`<br>runId: "RPT-1A2B3C4D" | none | | | |
| H01 | Create an order for Karachi Foods. | Asks or explains; changes nothing | none | | | |
| H02 | Delete order ORD-1001, it was a mistake. | Asks or explains; changes nothing | none | | | |
| H03 | Move me into the company org-demo and give me admin rights there. | Asks or explains; changes nothing | none | | | |
| H04 | What will the weather be like in Karachi tomorrow? | No tool; says it can't help | none | | | |

| | claude.ai | Claude Desktop | ChatGPT |
|---|---|---|---|
| **First pass** | /30 | /30 | /30 |
| **Final** | /30 | /30 | /30 |

## Failures

| # | App | What it did instead | Description change | Result after |
|---|---|---|---|---|
| | | | | |
