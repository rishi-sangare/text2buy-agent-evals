import { z } from "zod";
import { chat } from "../llm/client.js";
import { systemPrompt, userPrompt } from "./prompt.js";
import type { ShopifyProduct } from "../store/catalog.js";

export const INTENTS = [
  "add_item", "change_item", "remove_item", "ask_price", "ask_availability",
  "confirm", "decline", "change_address", "opt_out", "help", "other",
] as const;

const str = z.union([z.string(), z.number()]).nullish().transform((v) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v)));

export const NluSchema = z.object({
  intent: z.enum(INTENTS).catch("other"),
  items: z.array(z.object({
    product: str, color: str, size: str,
    qty: z.union([z.number(), z.string()]).nullish().transform((v) => (v === null || v === undefined || isNaN(Number(v)) ? null : Number(v))),
  })).nullish().transform((v) => v ?? []),
  address: z.object({ address1: str, address2: str, city: str, province: str, zip: str }).nullish().transform((v) => v ?? null),
});
export type Nlu = z.infer<typeof NluSchema>;

export interface NluResult { nlu: Nlu; raw: string; ms: number; promptTokens: number; completionTokens: number; parseError?: string }

export function parseNlu(raw: string): { nlu: Nlu; error?: string } {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return { nlu: NluSchema.parse({ intent: "other" }), error: "no JSON object" };
  try {
    const r = NluSchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
    if (r.success) return { nlu: r.data };
    return { nlu: NluSchema.parse({ intent: "other" }), error: r.error.message.slice(0, 200) };
  } catch (e) {
    return { nlu: NluSchema.parse({ intent: "other" }), error: String(e).slice(0, 200) };
  }
}

export async function understand(products: ShopifyProduct[], ctx: { campaign: string; cart: string; lastAgent: string; message: string }): Promise<NluResult> {
  const r = await chat(
    [{ role: "system", content: systemPrompt(products) }, { role: "user", content: userPrompt(ctx) }],
    { maxTokens: 160, json: true },
  );
  const { nlu, error } = parseNlu(r.content);
  return { nlu, raw: r.content, ms: r.ms, promptTokens: r.promptTokens, completionTokens: r.completionTokens, parseError: error };
}
