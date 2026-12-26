import { z } from "zod";

// Shared input rules. Each tool uses these, and the server checks them again on
// queue messages, so nothing reaches the database in an unexpected shape.

/** IDs in our own tables, such as cust-kf, prod-rice or ORD-1001. */
export const recordId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Use letters, digits, - and _ only (up to 64).");
export const reportId = z.string().trim().regex(/^RPT-[0-9A-F]{8}$/, "Expected an ID like RPT-1A2B3C4D.");
export const importId = z.string().trim().regex(/^IMP-[0-9A-F]{8}$/, "Expected an ID like IMP-1A2B3C4D.");

export const MAX_QUANTITY = 10_000;
export const quantity = z.number().int().min(1).max(MAX_QUANTITY);

const DAY_MS = 86_400_000;
/** A real calendar date, from 2000 to one year ahead. */
export const orderDate = z.iso
  .date("Expected a real date as YYYY-MM-DD.")
  .refine((value) => {
    const time = Date.parse(value);
    return time >= Date.UTC(2000, 0, 1) && time <= Date.now() + 365 * DAY_MS;
  }, "The date must be between 2000-01-01 and one year from today.");

export const orderItems = z
  .array(z.strictObject({ productId: recordId, quantity }))
  .min(1)
  .max(50)
  .refine(
    (items) => new Set(items.map((item) => item.productId)).size === items.length,
    "List each product once, with its total quantity.",
  );

/** Text that must stay on one line, so it can't imitate a new section or message. */
export const singleLine = (min: number, max: number) =>
  z.string().trim().min(min).max(max).regex(/^[^\r\n\t]*$/, "Use a single line of text.");

/** Who queued a piece of work. The role is left out: it must be looked up when the work runs. */
export const envelopeSchema = z.object({
  orgId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  requestId: z.string().min(1).max(128),
  tier: z.enum(["shared", "enterprise"]),
});
