import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ParsedSpend, SpendReader } from "../domain/spends.js";

/** Haiku helpers for Gmail: read an alert email the code couldn't, and write a draft (never sent). */

const READ_SPEND: Anthropic.Tool = {
  name: "read_spend",
  description: "Record the money movement in a bank, card or wallet alert email. Set is_transaction false for anything that is not a completed transaction (offers, OTPs, statements, reminders, failed payments).",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["is_transaction", "amount", "currency", "direction", "merchant", "account_last4"],
    properties: {
      is_transaction: { type: "boolean" },
      amount: { anyOf: [{ type: "number" }, { type: "null" }] },
      currency: { type: "string", description: "ISO code, INR unless the email says otherwise" },
      direction: { type: "string", enum: ["debit", "credit"] },
      merchant: { anyOf: [{ type: "string" }, { type: "null" }], description: "Who was paid or who paid, as written in the email" },
      account_last4: { anyOf: [{ type: "string" }, { type: "null" }] },
    },
  },
};

const Read = z.object({
  is_transaction: z.boolean(),
  amount: z.number().nullable(),
  currency: z.string(),
  direction: z.enum(["debit", "credit"]),
  merchant: z.string().nullable(),
  account_last4: z.string().nullable(),
});

const WRITE_DRAFT: Anthropic.Tool = {
  name: "write_draft",
  description: "Write the email draft.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["subject", "body"],
    properties: { subject: { type: "string" }, body: { type: "string" } },
  },
};

export interface DraftWriter {
  writeDraft(input: { title: string; words: string | null; notes: string | null; person: string | null }): Promise<{ subject: string; body: string }>;
}

export class ClaudeMail implements SpendReader, DraftWriter {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async read(mail: { subject: string; text: string }): Promise<ParsedSpend | null> {
    const r = await this.client.messages.create({
      model: this.opts.model,
      max_tokens: 400,
      tools: [READ_SPEND],
      tool_choice: { type: "tool", name: "read_spend" },
      messages: [{ role: "user", content: `Subject: ${mail.subject}\n\n${mail.text.slice(0, 1500)}` }],
    });
    const call = r.content.find((b) => b.type === "tool_use");
    const p = call ? Read.safeParse(call.input) : null;
    if (!p?.success || !p.data.is_transaction || !p.data.amount || p.data.amount <= 0) return null;
    return {
      amount: p.data.amount, currency: p.data.currency || "INR", direction: p.data.direction,
      merchant: p.data.merchant, account: p.data.account_last4?.replace(/\D/g, "").slice(-4) || null,
    };
  }

  async writeDraft(input: { title: string; words: string | null; notes: string | null; person: string | null }) {
    const r = await this.client.messages.create({
      model: this.opts.model,
      max_tokens: 1200,
      system:
        "You draft short emails for Saksham from a note in his LifeOS app. Plain, warm, direct; no filler. " +
        "Write in the language of his note (English or Hinglish); keep any Hindi or Urdu words exactly as he wrote them. " +
        "Sign off as Saksham. Use [square brackets] for anything you'd have to guess, like a date or a name.",
      tools: [WRITE_DRAFT],
      tool_choice: { type: "tool", name: "write_draft" },
      messages: [{ role: "user", content: JSON.stringify(input) }],
    });
    const call = r.content.find((b) => b.type === "tool_use");
    const p = call ? z.object({ subject: z.string(), body: z.string() }).safeParse(call.input) : null;
    if (!p?.success) return { subject: input.title, body: input.words ?? input.notes ?? "" };
    return p.data;
  }
}
