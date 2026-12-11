import { z } from "zod";

/** A real calendar day, YYYY-MM-DD. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((text) => {
    const date = new Date(`${text}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
    );
  }, "Invalid date");

/** Up to ten million dollars either way; never zero. */
export const AMOUNT_CENTS_MAX = 1_000_000_000;

export const transactionInput = z.object({
  date: isoDate,
  amountCents: z
    .number()
    .int()
    .refine(
      (cents) => cents !== 0 && Math.abs(cents) <= AMOUNT_CENTS_MAX,
      "Invalid amount",
    ),
  payee: z.string().min(1).max(200),
  category: z.string().max(100).default(""),
  notes: z.string().max(10_000).nullish(),
});

export const transaction = transactionInput.extend({
  id: z.string(),
  userId: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type TransactionInput = z.input<typeof transactionInput>;
export type Transaction = z.infer<typeof transaction>;
