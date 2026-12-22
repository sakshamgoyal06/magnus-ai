import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ParsedSpend, SpendReader } from "../domain/spends.js";
import { SPEND_CATEGORIES } from "../domain/spends.js";
import type { Classified, SpendClassifier } from "../domain/sortUnknowns.js";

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

const CLASSIFY: Anthropic.Tool = {
  name: "classify_spend",
  description: "Say what this bank alert really is, who was paid, and which spending category it belongs in.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "payee", "category", "confidence", "reason"],
    properties: {
      kind: {
        type: "string",
        enum: ["purchase", "person", "own_account", "card_bill", "refund", "not_a_transaction"],
        description: "purchase: paid a shop or service. person: paid an individual for something (a vendor, a friend). own_account: moved to the user's own account or wallet. card_bill: paid a credit card bill. refund: money back. not_a_transaction: an offer, OTP, notice or anything where money didn't move.",
      },
      payee: { anyOf: [{ type: "string" }, { type: "null" }], description: "Clean name of who was paid, as a person would say it (e.g. Swiggy, not SWIGGY8IN)" },
      category: { type: "string", enum: [...SPEND_CATEGORIES] },
      confidence: { type: "number", description: "0 to 1: how sure you are of the category" },
      reason: { type: "string", description: "One short line on why, in plain words" },
    },
  },
};

const ClassifiedZ = z.object({
  kind: z.enum(["purchase", "person", "own_account", "card_bill", "refund", "not_a_transaction"]),
  payee: z.string().nullable(), category: z.enum(SPEND_CATEGORIES), confidence: z.number(), reason: z.string(),
});

export interface DraftWriter {
  writeDraft(input: { title: string; words: string | null; notes: string | null; person: string | null }): Promise<{ subject: string; body: string }>;
}

export class ClaudeMail implements SpendReader, DraftWriter, SpendClassifier {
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

  async classify(x: { subject: string; text: string; amount: number; payee: string | null; owner: string | null }): Promise<Classified | null> {
    const r = await this.client.messages.create({
      model: this.opts.model,
      max_tokens: 400,
      system: "You sort an Indian user's bank and UPI alert emails into spending categories. Small UPI payments to a person's name are usually a local shop or vendor: guess from the amount and any words (a pan shop, a vegetable seller). Payments to the user's own name are own_account. Be honest about confidence.",
      tools: [CLASSIFY],
      tool_choice: { type: "tool", name: "classify_spend" },
      messages: [{
        role: "user",
        content: `User's name: ${x.owner ?? "unknown"}\nAmount: ₹${x.amount}\nPayee as read: ${x.payee ?? "unknown"}\nSubject: ${x.subject}\n\n${x.text.slice(0, 1500)}`,
      }],
    });
    const call = r.content.find((b) => b.type === "tool_use");
    const p = call ? ClassifiedZ.safeParse(call.input) : null;
    return p?.success ? { ...p.data, confidence: Math.max(0, Math.min(1, p.data.confidence)) } : null;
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
