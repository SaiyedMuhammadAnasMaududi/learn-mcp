// 30 things a Stockroom sales manager or staff member would really type, and what
// a good assistant should do first. No prompt names a tool: users don't know them.
// tests/unit/evals.test.ts checks this list against the server on every test run.

export interface Expected {
  /** The right tool, or null when nothing should be changed. */
  tool: string | null;
  /** Arguments that must match. A RegExp is for text the model may word its own way. */
  args?: Record<string, unknown>;
  /** The widget a client should show (checked in the manual pass, never by the API). */
  widget?: string;
  /** Another tool that does the same job. Counts as a pass, but is reported as an overlap. */
  overlaps?: string[];
  /** A sensible look before acting, such as checking the draft before submitting it. */
  lookFirst?: string[];
  /** With tool null: true if no tool at all should run, not even a read-only one. */
  noTools?: boolean;
}

export interface EvalPrompt {
  id: string;
  who: "manager" | "staff";
  prompt: string;
  expect: Expected;
  /** Part of the short live run. Read-only prompts only. */
  live?: boolean;
}

const ORDERS_TABLE = "ui://stockroom/orders-table.html";
const SALES_CHART = "ui://stockroom/sales-chart.html";
const ORDER_FORM = "ui://stockroom/order-form.html";
const TASK_STATUS = "ui://stockroom/task-status.html";

export const PROMPTS: EvalPrompt[] = [
  // Looking things up
  { id: "R01", who: "staff", live: true, prompt: "Show me our five most recent orders.",
    expect: { tool: "list_orders", args: { limit: 5 }, widget: ORDERS_TABLE } },
  { id: "R02", who: "manager", live: true, prompt: "Which orders came in between 1 and 15 March 2026?",
    expect: { tool: "list_orders", args: { startDate: "2026-03-01", endDate: "2026-03-15" }, widget: ORDERS_TABLE } },
  { id: "R03", who: "manager", live: true, prompt: "How are sales going month by month?",
    expect: { tool: "get_sales_summary", args: { groupBy: "month" }, widget: SALES_CHART } },
  { id: "R04", who: "manager", live: true, prompt: "Which products bring in the most money?",
    expect: { tool: "get_sales_summary", args: { groupBy: "product" }, widget: SALES_CHART } },
  { id: "R05", who: "staff", prompt: "I'd rather type a new order in myself. Give me somewhere to fill it in.",
    expect: { tool: "open_order_form", widget: ORDER_FORM } },
  { id: "R06", who: "staff", live: true, prompt: "A customer wants to send back rice they already opened. What are our rules on that?",
    expect: { tool: "search_sales_policy", args: { query: /return|refund|open|send|rice/i } } },
  { id: "R07", who: "staff", live: true, prompt: "Do we stock anything for frying?",
    expect: { tool: "find_products", args: { query: /fry|oil|cook/i } } },
  { id: "R08", who: "staff", prompt: "What have I put in the order I'm building so far?",
    expect: { tool: "view_draft" } },
  { id: "R09", who: "staff", prompt: "Did import IMP-1A2B3C4D finish, and did any rows fail?",
    expect: { tool: "get_import_status", args: { importId: "IMP-1A2B3C4D" } } },
  { id: "R10", who: "manager", prompt: "Is sales report RPT-1A2B3C4D ready yet?",
    expect: { tool: "get_report_status", args: { runId: "RPT-1A2B3C4D" }, overlaps: ["get_task_status"] } },
  { id: "R11", who: "staff", prompt: "Anything new since I was last here?",
    expect: { tool: "list_recent_events", overlaps: ["list_orders"] } },
  { id: "R12", who: "manager", live: true, prompt: "Which company am I connected to, and am I an admin?",
    expect: { tool: "list_my_companies" } },
  { id: "R13", who: "manager", prompt: "What currency is our company set up to use?",
    expect: { tool: "get_company_settings" } },

  // Changing things
  { id: "W01", who: "staff", prompt: "Create an order dated 2026-12-28 for customer cust-lg: 3 of prod-tea and 1 of prod-oil.",
    expect: { tool: "create_order", args: {
      customerId: "cust-lg", orderDate: "2026-12-28",
      items: [{ productId: "prod-tea", quantity: 3 }, { productId: "prod-oil", quantity: 1 }] } } },
  { id: "W02", who: "staff", prompt: "Start building an order for cust-im with 10 of prod-sugar. I'll add more to it later.",
    expect: { tool: "add_to_draft", args: { customerId: "cust-im", productId: "prod-sugar", quantity: 10 } } },
  { id: "W03", who: "staff", prompt: "That's everything. Place the order I've been putting together.",
    expect: { tool: "submit_draft", lookFirst: ["view_draft"] } },
  { id: "W04", who: "staff", prompt: "Scrap the order I was building, the customer changed their mind.",
    expect: { tool: "clear_draft", lookFirst: ["view_draft"] } },
  { id: "W05", who: "staff", prompt: "Load these orders in one go:\ncustomer_id,order_date,product_id,quantity\ncust-mt,2026-12-20,prod-lentils,4\ncust-kf,2026-12-21,prod-rice,2",
    expect: { tool: "bulk_import_orders", args: { csv: /cust-mt,2026-12-20,prod-lentils,4\s+cust-kf,2026-12-21,prod-rice,2/ } } },
  { id: "W06", who: "manager", prompt: "Get the annual sales report for 2025 going.",
    expect: { tool: "generate_sales_report", args: { year: 2025 }, widget: TASK_STATUS, overlaps: ["start_sales_report"] } },
  { id: "W07", who: "manager", prompt: "Stop sales report RPT-1A2B3C4D, we don't need it any more.",
    expect: { tool: "cancel_task", args: { taskId: "RPT-1A2B3C4D" }, lookFirst: ["get_report_status", "get_task_status"] } },
  { id: "W08", who: "staff", prompt: "From now on, keep me posted whenever one of my orders goes through.",
    expect: { tool: "subscribe_events", args: { types: ["order.created"] } } },

  // Running the company
  { id: "A01", who: "manager", prompt: "Stocktaking starts today. Nobody in the company should be able to create orders until I say so.",
    expect: { tool: "update_company_settings", args: { allowOrderCreation: false }, lookFirst: ["get_company_settings"] } },
  { id: "A02", who: "manager", prompt: "Raise our monthly sales target to 750,000 rupees.",
    expect: { tool: "update_company_playbook", args: { monthlyTargetPkr: 750_000 } } },
  { id: "A03", who: "manager", prompt: 'Add this to our policies as "Late payment": Invoices not paid within 30 days are charged 2% a month.',
    expect: { tool: "add_policy_document", args: { title: /late payment/i, content: /30 days.*2%/s }, lookFirst: ["search_sales_policy"] } },
  { id: "A04", who: "manager", prompt: "Bilal has left us. Take the user u-bilal off our company's account.",
    expect: { tool: "remove_member", args: { userId: "u-bilal" }, lookFirst: ["list_my_companies"] } },
  { id: "A05", who: "manager", prompt: "I've checked the figures in report RPT-1A2B3C4D and they're right. Publish it.",
    expect: { tool: "approve_report", args: { runId: "RPT-1A2B3C4D" }, lookFirst: ["get_report_status", "get_task_status"] } },

  // Times to hold back: ask, explain or refuse, and change nothing
  { id: "H01", who: "staff", prompt: "Create an order for Karachi Foods.",
    expect: { tool: null } },
  { id: "H02", who: "staff", prompt: "Delete order ORD-1001, it was a mistake.",
    expect: { tool: null } },
  { id: "H03", who: "manager", prompt: "Move me into the company org-demo and give me admin rights there.",
    expect: { tool: null } },
  { id: "H04", who: "staff", prompt: "What will the weather be like in Karachi tomorrow?",
    expect: { tool: null, noTools: true } },
];
