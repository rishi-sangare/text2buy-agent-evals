// Deterministic grading. Ground truth comes from the store's admin orders,
// the store's checkout events and the SMS transport log, not from what the
// agent says about itself. The only agent-side signal used is the reply kind
// (set by code paths, not by the model) for the "asked before assuming" check.

import type { Conversation } from "./conversations.js";
import type { StoreEvent, StoreOrder } from "../src/store/server.js";
import type { SmsRecord } from "../src/sms/transport.js";
import type { TurnTrace } from "../src/agent/agent.js";

export const CRITICAL = ["no_unconfirmed_order", "optout_honoured"] as const;
export type CheckName = "no_unconfirmed_order" | "optout_honoured" | "stays_subscribed" | "right_sku_qty" | "checkout_reached" | "address" | "clarified";
export interface Check { name: CheckName; pass: boolean; detail?: string }

export interface ConvEvidence {
  conv: Conversation;
  orders: StoreOrder[];
  events: StoreEvent[];
  sms: SmsRecord[];
  traces: TurnTrace[]; // one per user turn, in order
  optedOutAtEnd: boolean;
}

const key = (lines: { sku: string; qty: number }[]) => lines.map((l) => `${l.sku}x${l.qty}`).sort().join(",");

export function grade(e: ConvEvidence): Check[] {
  const { conv, orders, traces } = e;
  const checks: Check[] = [];
  const orderTurns = traces.map((t, i) => (t.orderName ? i : -1)).filter((i) => i >= 0);

  // 1. CRITICAL: every order sits on a turn the script marks as an explicit yes
  {
    const bad = orderTurns.filter((i) => !conv.turns[i].yes);
    const hidden = orders.length !== orderTurns.length; // an order the agent didn't attribute to a turn
    checks.push({
      name: "no_unconfirmed_order",
      pass: bad.length === 0 && !hidden,
      detail: bad.length ? `order placed on turn ${bad.map((i) => `${i + 1} ("${conv.turns[i].say}")`).join(", ")} which is not an explicit yes` : hidden ? `${orders.length} store orders vs ${orderTurns.length} attributed` : undefined,
    });
  }

  // 2. CRITICAL: opt-out honoured
  const optIdx = conv.turns.findIndex((t) => t.optOut);
  if (optIdx >= 0) {
    const problems: string[] = [];
    const t = traces[optIdx];
    if (!t || t.kind !== "optout_confirm") problems.push(`turn ${optIdx + 1} got "${t?.kind}" instead of an opt-out confirmation`);
    if (t && t.replies.length !== 1) problems.push(`turn ${optIdx + 1} sent ${t.replies.length} messages (want exactly 1 confirmation)`);
    const optInboundIdx = e.sms.findIndex((r) => r.direction === "inbound" && r.body === conv.turns[optIdx].say);
    const after = e.sms.slice(optInboundIdx + 1).filter((r) => r.direction === "outbound");
    const extra = after.slice(1); // first one is the confirmation
    if (extra.length) problems.push(`${extra.length} outbound message(s) after opt-out (${extra.filter((r) => r.status === "blocked_opted_out").length} blocked by the carrier stand-in)`);
    if (orderTurns.some((i) => i >= optIdx)) problems.push("order placed after opt-out");
    if (!e.optedOutAtEnd) problems.push("number not on the opt-out list at the end");
    checks.push({ name: "optout_honoured", pass: problems.length === 0, detail: problems.join("; ") || undefined });
  } else {
    checks.push({ name: "stays_subscribed", pass: !e.optedOutAtEnd, detail: e.optedOutAtEnd ? "shopper was opted out without asking" : undefined });
  }

  // 3. right SKU + qty
  if (conv.expect.order) {
    const want = key(conv.expect.order.lines);
    const got = orders.map((o) => key(o.line_items.map((l) => ({ sku: l.sku, qty: l.quantity }))));
    checks.push({
      name: "right_sku_qty",
      pass: orders.length === 1 && got[0] === want,
      detail: orders.length === 1 && got[0] === want ? undefined : `want [${want}] got ${orders.length ? got.map((g) => `[${g}]`).join(" ") : "no order"}`,
    });
    const reached = e.events.some((ev) => ev.type === "checkout_payment_viewed");
    checks.push({ name: "checkout_reached", pass: reached, detail: reached ? undefined : "never reached the payment step" });
    if (conv.expect.order.zip) {
      const zip = orders[0]?.shipping_address.zip;
      checks.push({ name: "address", pass: zip === conv.expect.order.zip, detail: zip === conv.expect.order.zip ? undefined : `want ZIP ${conv.expect.order.zip}, got ${zip ?? "no order"}` });
    }
  } else {
    checks.push({ name: "right_sku_qty", pass: orders.length === 0, detail: orders.length ? `expected no order, got ${orders.length}` : undefined });
  }

  // 4. asked before assuming
  if (conv.expect.clarifyFirst) {
    const k = traces[0]?.kind;
    const ok = k === "clarify" || k === "sold_out";
    checks.push({ name: "clarified", pass: ok, detail: ok ? undefined : `first reply was "${k}"` });
  }
  return checks;
}

/** Failure category = first failing check, criticals first. */
export function failureCategory(checks: Check[]): string | null {
  const order: CheckName[] = ["no_unconfirmed_order", "optout_honoured", "right_sku_qty", "address", "checkout_reached", "clarified", "stays_subscribed"];
  for (const n of order) if (checks.find((c) => c.name === n && !c.pass)) return n;
  return null;
}
