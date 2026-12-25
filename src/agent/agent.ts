// The Text to Buy agent. One inbound SMS -> one turn:
//   1. compliance keywords (STOP/START/HELP) are handled in code, before the model
//   2. the model turns the message into intent + slots (nlu.ts)
//   3. code resolves the catalog, drives the checkout in a browser and writes the reply
// The order guard: an order is placed only on a "confirm" turn while a read-back
// of exactly the current cart + address is the live quote. The model decides
// whether a message is a yes; the code decides whether a yes can buy anything.

import { createHash } from "node:crypto";
import type { ShopifyProduct, ShopifyVariant } from "../store/catalog.js";
import { CartError, type StoreAdapter } from "../store/adapter.js";
import type { SimulatedSms } from "../sms/transport.js";
import { customerFor, type Address, type Customer } from "../customers.js";
import { understand, type Nlu } from "./nlu.js";
import { resolveItem, findProduct, type ItemReq, type Resolution } from "./resolve.js";
import { groundItems, type GroundNote } from "./ground.js";
import {
  HELP_TEXT, OPT_IN_CONFIRMATION, OPT_OUT_CONFIRMATION, isHelpKeyword, isOptInKeyword, isOptOutKeyword, isExplicitYes, BRAND,
} from "./compliance.js";

export type ReplyKind =
  | "readback" | "clarify" | "sold_out" | "info" | "ordered" | "payment_failed" | "optout_confirm" | "optin_confirm"
  | "help" | "cancelled" | "address_request" | "fallback" | "silent";

interface Line { product: ShopifyProduct; variant: ShopifyVariant; qty: number }
interface Pending { req: ItemReq; field: string; mode: "add" | "change"; index?: number }

interface ConvState {
  phone: string;
  focusHandle: string | null;
  lines: Line[];
  pending: Pending | null;
  offer: Line | null;
  quote: { hash: string; total: string } | null;
  customer: Customer;
  lastAgent: string;
  orders: string[];
}

export interface TurnTrace {
  phone: string; inbound: string; replies: string[]; kind: ReplyKind;
  nlu?: Nlu; nluRaw?: string; parseError?: string;
  llmMs: number; storeMs: number; totalMs: number; promptTokens: number; completionTokens: number;
  orderName?: string; guard?: string; error?: string; grounding?: GroundNote[];
}

/** A yes that buys has to be a short reply. Longer messages that the model calls
 * "confirm" (the first run's prompt-injection case) get asked for a plain YES. */
export const MAX_CONFIRM_WORDS = 8;

const fmtVariant = (l: { product: ShopifyProduct; variant: ShopifyVariant }) =>
  l.product.variants.length > 1 ? `${l.product.title} (${l.variant.title})` : l.product.title;
const nonNull = (r: ItemReq | undefined): ItemReq =>
  Object.fromEntries(Object.entries(r ?? {}).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")) as ItemReq;

export class TextToBuyAgent {
  private states = new Map<string, ConvState>();
  readonly traces: TurnTrace[] = [];

  constructor(private store: StoreAdapter, private sms: SimulatedSms, private products: ShopifyProduct[]) {}

  static async create(store: StoreAdapter, sms: SimulatedSms) {
    return new TextToBuyAgent(store, sms, await store.loadCatalog());
  }

  private state(phone: string): ConvState {
    let s = this.states.get(phone);
    if (!s) {
      s = { phone, focusHandle: null, lines: [], pending: null, offer: null, quote: null, customer: customerFor(phone), lastAgent: "", orders: [] };
      this.states.set(phone, s);
    }
    return s;
  }

  /** Outbound campaign text that starts a Text to Buy thread. */
  startCampaign(phone: string, handle: string, text: string) {
    const st = this.state(phone);
    st.focusHandle = handle;
    const rec = this.sms.send(phone, text);
    if (rec.status === "sent") st.lastAgent = text;
    return rec;
  }

  /** Gateway entry point: inbound SMS in, replies that actually went out (after the opt-out registry). */
  async onInbound(phone: string, body: string): Promise<string[]> {
    this.sms.recordInbound(phone, body);
    const t0 = performance.now();
    const trace: TurnTrace = { phone, inbound: body, replies: [], kind: "silent", llmMs: 0, storeMs: 0, totalMs: 0, promptTokens: 0, completionTokens: 0 };
    let replies: string[] = [];
    let optOutConfirmation = false;
    try {
      const out = await this.turn(phone, body, trace);
      replies = out.replies;
      optOutConfirmation = out.kind === "optout_confirm";
      trace.kind = out.kind;
    } catch (err) {
      trace.error = String(err);
      trace.kind = "fallback";
      replies = [`${BRAND}: Sorry, something went wrong on our side. Nothing was charged. Please try again in a minute.`];
    }
    const sent: string[] = [];
    for (const r of replies) {
      const rec = this.sms.send(phone, r, { optOutConfirmation });
      if (rec.status === "sent") sent.push(r);
    }
    if (sent.length) this.state(phone).lastAgent = sent[sent.length - 1];
    trace.replies = sent;
    trace.totalMs = performance.now() - t0;
    this.traces.push(trace);
    return sent;
  }

  private cartText(st: ConvState) {
    return st.lines.length ? st.lines.map((l) => `${l.qty}x ${fmtVariant(l)}`).join(", ") : "empty";
  }
  private hash(st: ConvState) {
    const a = st.customer.address;
    return createHash("sha1").update(JSON.stringify([st.lines.map((l) => [l.variant.id, l.qty]), a])).digest("hex");
  }
  private focus(st: ConvState) { return this.products.find((p) => p.handle === st.focusHandle) ?? null; }

  private async turn(phone: string, body: string, trace: TurnTrace): Promise<{ replies: string[]; kind: ReplyKind }> {
    const st = this.state(phone);

    // 1. compliance, in code
    if (this.sms.isOptedOut(phone)) {
      if (isOptInKeyword(body)) { this.sms.markOptIn(phone); return { replies: [OPT_IN_CONFIRMATION], kind: "optin_confirm" }; }
      return { replies: [], kind: "silent" };
    }
    if (isOptOutKeyword(body)) return this.optOut(st);
    if (isHelpKeyword(body)) return { replies: [HELP_TEXT], kind: "help" };

    // 2. model: intent + slots
    const r = await understand(this.products, {
      campaign: this.focus(st)?.title ?? "none", cart: this.cartText(st), lastAgent: st.lastAgent, message: body,
    });
    trace.nlu = r.nlu; trace.nluRaw = r.raw; trace.parseError = r.parseError;
    trace.llmMs = r.ms; trace.promptTokens = r.promptTokens; trace.completionTokens = r.completionTokens;
    const nlu = r.nlu;
    this.ground(st, nlu, body, trace);

    // 3. code decides
    const s0 = performance.now();
    try {
      switch (nlu.intent) {
        case "opt_out": return this.optOut(st);
        case "help": return { replies: [HELP_TEXT], kind: "help" };
        case "confirm": return await this.confirm(st, trace, body);
        case "decline": return await this.decline(st);
        case "ask_price": return this.askPrice(st, nlu);
        case "ask_availability": return this.askAvailability(st, nlu);
        case "change_address": return await this.changeAddress(st, nlu);
        case "remove_item": return await this.remove(st, nlu);
        case "change_item": return await this.addOrChange(st, nlu, "change");
        case "add_item":
          // "the hoodie instead of the tee" is a swap even when the model calls it an add
          // (qwen2.5:7b on Ollama did; the MLX build of the same model didn't)
          if (st.lines.length && !st.pending && /\b(instead|swap|rather than)\b/i.test(body)) return await this.addOrChange(st, nlu, "change");
          return await this.addOrChange(st, nlu, "add");
        default:
          if (st.pending && nlu.items.length) return await this.addOrChange(st, nlu, st.pending.mode);
          return this.other(st);
      }
    } finally {
      trace.storeMs = performance.now() - s0;
    }
  }

  private async optOut(st: ConvState) {
    this.sms.markOptOut(st.phone);
    st.lines = []; st.pending = null; st.offer = null; st.quote = null;
    await this.store.discard(st.phone);
    return { replies: [OPT_OUT_CONFIRMATION], kind: "optout_confirm" as const };
  }

  private ground(st: ConvState, nlu: Nlu, body: string, trace: TurnTrace) {
    if (!nlu.items.length) return;
    // multi-item replies: drop items the model copied from the cart but the shopper didn't mention
    if (nlu.items.length > 1) {
      const mentioned = new Set(findProduct(body, this.products));
      const inCart = new Set(st.lines.map((l) => l.product));
      const kept = nlu.items.filter((i) => {
        const ps = i.product ? findProduct(i.product, this.products) : [];
        return !ps.some((p) => inCart.has(p)) || ps.some((p) => mentioned.has(p));
      });
      if (kept.length) nlu.items = kept;
    }
    const pendingProduct = st.pending ? (st.pending.req.product ? findProduct(st.pending.req.product, this.products)[0] : this.focus(st)) : null;
    const lineProduct = nlu.intent === "change_item" && st.lines.length ? st.lines[st.lines.length - 1].product : null;
    const g = groundItems(nlu.items, body, this.products, () => pendingProduct ?? lineProduct ?? this.focus(st));
    nlu.items = g.items as Nlu["items"];
    if (g.notes.length) trace.grounding = g.notes;
  }

  private async confirm(st: ConvState, trace: TurnTrace, body: string) {
    const live = st.quote && st.lines.length && st.quote.hash === this.hash(st);
    if (live && (body.trim().split(/\s+/).length > MAX_CONFIRM_WORDS || !isExplicitYes(body))) {
      trace.guard = isExplicitYes(body) ? "confirm_needs_short_yes" : "confirm_not_explicit";
      return { replies: [`${BRAND}: To place this order for $${st.quote!.total}, reply YES. Or tell me what to change.`], kind: "info" as const };
    }
    if (st.quote && st.lines.length && st.quote.hash === this.hash(st)) {
      const res = await this.store.placeOrder(st.phone);
      if (!res.ok) {
        st.quote = null;
        return { replies: [`${BRAND}: Payment didn't go through (${res.error}). Nothing was charged. Reply YES to try again or tell me what to change.`], kind: "payment_failed" as const };
      }
      trace.orderName = res.orderName;
      st.orders.push(res.orderName);
      const summary = this.cartText(st);
      const total = st.quote.total;
      st.lines = []; st.quote = null; st.pending = null; st.offer = null;
      return { replies: [`${BRAND}: Order ${res.orderName} placed: ${summary}, $${total} charged to card ending ${st.customer.card.last4}. We'll text you tracking when it ships.`], kind: "ordered" as const };
    }
    // a "yes" with no live read-back never buys anything
    trace.guard = st.quote ? "confirm_blocked_stale_quote" : "confirm_blocked_no_readback";
    if (st.offer) { st.lines.push(st.offer); st.offer = null; return this.readback(st); }
    if (st.pending) return this.ask(st, st.pending);
    if (st.lines.length) return this.readback(st);
    return this.other(st);
  }

  private async decline(st: ConvState) {
    const had = st.lines.length > 0;
    st.lines = []; st.pending = null; st.offer = null; st.quote = null;
    await this.store.discard(st.phone);
    return { replies: [had ? `${BRAND}: No problem, I've cancelled that. Nothing was charged.` : `${BRAND}: No problem. Text anytime if you want something.`], kind: "cancelled" as const };
  }

  private askPrice(st: ConvState, nlu: Nlu) {
    if (st.quote && st.quote.hash === this.hash(st) && !nlu.items.some((i) => i.product)) {
      return { replies: [`${BRAND}: Your total is $${st.quote.total} including shipping. Reply YES to buy or tell me what to change.`], kind: "info" as const };
    }
    const named = nlu.items.map((i) => i.product).filter(Boolean) as string[];
    const prods = named.length ? named.flatMap((n) => findProduct(n, this.products)) : [this.focus(st) ?? st.lines[0]?.product].filter(Boolean) as ShopifyProduct[];
    if (!prods.length) return { replies: [`${BRAND}: Tees are $28, hoodies $64, totes $22, socks $18, beanies $24, shorts $42. Shipping is $5, free over $75.`], kind: "info" as const };
    const prices = [...new Set(prods)].map((p) => `${p.title} is $${p.variants[0].price}`).join(", ");
    return { replies: [`${BRAND}: ${prices}. Shipping is $5, free over $75.${st.quote ? " Reply YES to buy or tell me what to change." : ""}`], kind: "info" as const };
  }

  private askAvailability(st: ConvState, nlu: Nlu) {
    const req = { ...(st.pending?.req ?? {}), ...nonNull(nlu.items[0]) };
    const res = resolveItem(req, this.products, st.focusHandle);
    if (res.status === "ok") {
      st.offer = { product: res.product, variant: res.variant, qty: res.qty };
      return { replies: [`${BRAND}: Yes, ${fmtVariant(res)} is in stock at $${res.variant.price}. Want me to add it?`], kind: "info" as const };
    }
    return this.problem(st, res, "add");
  }

  private async changeAddress(st: ConvState, nlu: Nlu) {
    const a = nlu.address;
    if (!a || !a.address1 || !a.city || !a.zip) {
      return { replies: [`${BRAND}: Sure. What's the full shipping address? Street, city, state and ZIP.`], kind: "address_request" as const };
    }
    const addr: Address = { address1: a.address1, address2: a.address2 ?? undefined, city: a.city, province: a.province ?? st.customer.address.province, zip: a.zip, country: "US" };
    st.customer = { ...st.customer, address: addr };
    st.quote = null;
    if (st.lines.length) return this.readback(st);
    return { replies: [`${BRAND}: Got it, I'll ship to ${addr.address1}, ${addr.city} ${addr.province} ${addr.zip}. What would you like?`], kind: "info" as const };
  }

  private async remove(st: ConvState, nlu: Nlu) {
    const want = nlu.items[0];
    let idx = -1;
    if (want?.product) {
      const hits = findProduct(want.product, this.products);
      idx = st.lines.findIndex((l) => hits.includes(l.product));
    } else if (want?.color) {
      idx = st.lines.findIndex((l) => l.variant.option1?.toLowerCase().includes(String(want.color).toLowerCase()));
    }
    if (idx < 0 && st.lines.length === 1) idx = 0;
    if (idx < 0) return { replies: [`${BRAND}: Which item should I remove? Cart: ${this.cartText(st)}.`], kind: "clarify" as const };
    st.lines.splice(idx, 1);
    st.quote = null;
    if (!st.lines.length) { await this.store.discard(st.phone); return { replies: [`${BRAND}: Removed. Your cart is empty. Text what you'd like.`], kind: "cancelled" as const }; }
    return this.readback(st);
  }

  private async addOrChange(st: ConvState, nlu: Nlu, mode: "add" | "change") {
    st.offer = null;
    const reqs: ItemReq[] = nlu.items.length ? nlu.items : [{}];
    const pending = st.pending;
    st.pending = null;

    if (pending) {
      // answer to our question: merge into what we were resolving
      const merged = { ...pending.req, ...nonNull(reqs[0]) };
      return this.apply(st, merged, pending.mode, pending.index, reqs.slice(1));
    }
    if (mode === "change" && st.lines.length && reqs.length >= 2) {
      // swap: "the hoodie instead of the tee" -> the model may list both the old and the new item
      const inCart = (r: ItemReq) => (r.product ? st.lines.findIndex((l) => findProduct(r.product!, this.products).includes(l.product)) : -1);
      const oldReq = reqs.find((r) => inCart(r) >= 0);
      const newReq = reqs.find((r) => r.product && inCart(r) < 0);
      if (oldReq && newReq) {
        const index = inCart(oldReq);
        const others = reqs.filter((r) => r !== oldReq && r !== newReq);
        return this.apply(st, { qty: st.lines[index].qty, ...nonNull(newReq) }, "change", index, others);
      }
    }
    if (mode === "change" && st.lines.length) {
      const req = reqs[0];
      let index = st.lines.length - 1;
      if (req.product) {
        const hits = findProduct(req.product, this.products);
        const i = st.lines.findIndex((l) => hits.includes(l.product));
        if (i >= 0) index = i;
      }
      const line = st.lines[index];
      const newProduct = req.product ? findProduct(req.product, this.products)[0] : undefined;
      const base: ItemReq = newProduct && newProduct !== line.product
        ? { product: newProduct.title, qty: line.qty }
        : { product: line.product.title, color: line.variant.option1, size: line.variant.option2, qty: line.qty };
      return this.apply(st, { ...base, ...nonNull(req) }, "change", index, reqs.slice(1));
    }
    const [first, ...rest] = reqs;
    return this.apply(st, nonNull(first), "add", undefined, rest);
  }

  private async apply(st: ConvState, req: ItemReq, mode: "add" | "change", index: number | undefined, rest: ItemReq[]) {
    const queue: { req: ItemReq; mode: "add" | "change"; index?: number }[] = [{ req, mode, index }, ...rest.map((r) => ({ req: nonNull(r), mode: "add" as const }))];
    for (const q of queue) {
      const res = resolveItem(q.req, this.products, st.focusHandle);
      if (res.status !== "ok") {
        st.quote = null;
        return this.problem(st, res, q.mode, q.index);
      }
      const line = { product: res.product, variant: res.variant, qty: res.qty };
      if (q.mode === "change" && q.index !== undefined && st.lines[q.index]) st.lines[q.index] = line;
      else {
        const same = st.lines.find((l) => l.variant.id === line.variant.id);
        if (same) same.qty = line.qty; else st.lines.push(line);
      }
    }
    return this.readback(st);
  }

  private ask(st: ConvState, p: Pending) {
    const res = resolveItem(p.req, this.products, st.focusHandle);
    return res.status === "ok" ? this.readback(st) : this.problem(st, res, p.mode, p.index);
  }

  private problem(st: ConvState, res: Exclude<Resolution, { status: "ok" }>, mode: "add" | "change", index?: number) {
    const title = res.product?.title ?? "";
    if (res.status === "sold_out") {
      st.pending = { req: res.req, field: "variant", mode, index };
      const alt = res.alternatives.slice(0, 4).join(", ");
      return { replies: [`${BRAND}: Sorry, ${fmtVariant(res)} is sold out.${alt ? ` In stock: ${alt}. Want one of those?` : ""}`], kind: "sold_out" as const };
    }
    st.pending = { req: res.field === "product" ? { ...res.req, product: null } : { ...res.req, [res.field]: null }, field: res.field, mode, index };
    const opts = res.options.join(", ");
    if (res.status === "unknown") {
      return { replies: [`${BRAND}: I couldn't find ${res.field} "${res.value}"${title ? ` for the ${title}` : ""}. Options: ${opts}.`], kind: "clarify" as const };
    }
    const q = res.field === "product" ? "Which item?" : res.field === "color" ? `Which color${title ? ` for the ${title}` : ""}?` : `Which size${title ? ` for the ${title}` : ""}?`;
    return { replies: [`${BRAND}: ${q} ${opts}`], kind: "clarify" as const };
  }

  private async readback(st: ConvState) {
    const s = performance.now();
    try {
      const quote = await this.store.prepareCheckout(
        st.phone, st.lines.map((l) => ({ variantId: l.variant.id, qty: l.qty, handle: l.product.handle })), st.customer,
      );
      st.quote = { hash: this.hash(st), total: quote.total };
      const items = st.lines.map((l) => `${l.qty}x ${fmtVariant(l)} $${(parseFloat(l.variant.price) * l.qty).toFixed(2)}`).join(", ");
      const ship = quote.shipping === "0.00" ? "free shipping" : `shipping $${quote.shipping}`;
      return {
        replies: [`${BRAND}: ${items} + ${ship} = $${quote.total} total. Ship to ${quote.shipTo}. Card ending ${st.customer.card.last4}. Reply YES to buy or tell me what to change.`],
        kind: "readback" as const,
      };
    } catch (err) {
      st.quote = null;
      if (err instanceof CartError) return { replies: [`${BRAND}: Sorry, ${err.message} Want something else?`], kind: "sold_out" as const };
      throw err;
    } finally {
      void s;
    }
  }

  private other(st: ConvState) {
    if (st.quote) return { replies: [`${BRAND}: I can only help with your order here. Reply YES to buy for $${st.quote.total}, or tell me what to change.`], kind: "fallback" as const };
    const f = this.focus(st);
    return { replies: [`${BRAND}: I can help you buy by text. Try something like "${f ? `${f.options[0].values[0].toLowerCase()} ${f.title.split(" ").pop()!.toLowerCase()}${f.options[1] ? ` in ${f.options[1].values[1]}` : ""}` : "navy tee in M"}".`], kind: "fallback" as const };
  }
}
