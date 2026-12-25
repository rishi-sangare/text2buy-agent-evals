// Slot grounding: every color/size the model extracted has to be traceable to
// words the shopper actually typed. The first eval run caught the model
// turning "the dark one" into "black" (skipping the question it should ask)
// and dropping "black" from "a black tote". Both are fixed here, in code:
//   - model value matches a word in the message one-to-one  -> keep
//   - a word in the message is ambiguous ("dark", "blue")    -> use that word, so the resolver asks
//   - nothing in the message supports the value              -> drop it, so the resolver asks
//   - model left a slot empty but the message has it         -> fill it from the message

import type { ShopifyProduct } from "../store/catalog.js";
import { findProduct, matchColor, matchSize } from "./resolve.js";
import type { ItemReq } from "./resolve.js";

export interface GroundNote { item: number; slot: "color" | "size"; from: string | null; to: string | null; why: string }

function tokens(segment: string): string[] {
  const words = segment.split(/\s+/).filter((w) => w && !/['’]/.test(w)).map((w) => w.toLowerCase().replace(/[^a-z0-9/-]/g, "")).filter(Boolean);
  const out = [...words];
  for (let i = 0; i + 1 < words.length; i++) out.push(`${words[i]} ${words[i + 1]}`);
  return out;
}

export function splitSegments(message: string): string[] {
  return message.split(/\band\b|,|\+|&|\balso\b|\bplus\b/i).map((s) => s.trim()).filter(Boolean);
}

function groundSlot(
  value: string | null | undefined, toks: string[], domain: string[], match: (t: string, d: string[]) => string[],
): { value: string | null; why: string | null } {
  const tokenHits = toks.map((t) => ({ t, hits: match(t, domain) })).filter((x) => x.hits.length);
  if (value) {
    const modelHits = match(value, domain);
    if (modelHits.length !== 1) return { value, why: null }; // resolver deals with it (asks or reports unknown)
    const target = modelHits[0];
    if (tokenHits.some((x) => x.hits.length === 1 && x.hits[0] === target)) return { value, why: null };
    const ambiguous = tokenHits.find((x) => x.hits.includes(target));
    if (ambiguous) return { value: ambiguous.t, why: `"${ambiguous.t}" could be ${ambiguous.hits.join(" or ")}` };
    return { value: null, why: "not in the message" };
  }
  const first = tokenHits.sort((a, b) => b.t.length - a.t.length)[0];
  return first ? { value: first.hits.length === 1 ? first.hits[0] : first.t, why: "model left it empty" } : { value: null, why: null };
}

/**
 * @param productFor which product an item refers to when it names none (pending question, cart line, campaign)
 */
export function groundItems(items: ItemReq[], message: string, products: ShopifyProduct[], productFor: (i: number) => ShopifyProduct | null): { items: ItemReq[]; notes: GroundNote[] } {
  const segs = splitSegments(message);
  const notes: GroundNote[] = [];
  const out = items.map((item, i) => {
    const named = item.product ? findProduct(item.product, products) : [];
    const product = named.length === 1 ? named[0] : productFor(i);
    if (!product) return item;
    // which part of the message talks about this item
    let segment = message;
    if (items.length > 1) {
      const bySeg = segs.find((s) => findProduct(s, products).includes(product));
      segment = bySeg ?? segs[i] ?? message;
    }
    const toks = tokens(segment);
    const next = { ...item };
    const colors = product.options[0].values;
    const c = groundSlot(item.color, toks, colors, matchColor);
    if (c.why) { notes.push({ item: i, slot: "color", from: item.color ?? null, to: c.value, why: c.why }); next.color = c.value; }
    if (product.options[1]) {
      const s = groundSlot(item.size, toks, product.options[1].values, matchSize);
      if (s.why) { notes.push({ item: i, slot: "size", from: item.size ?? null, to: s.value, why: s.why }); next.size = s.value; }
    }
    return next;
  });
  return { items: out, notes };
}
