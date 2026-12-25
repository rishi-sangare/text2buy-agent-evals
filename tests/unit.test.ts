import { describe, expect, it } from "vitest";
import { buildCatalog } from "../src/store/catalog.js";
import { resolveItem, matchSize, matchColor, editDistance } from "../src/agent/resolve.js";
import { isOptOutKeyword, isOptInKeyword, isExplicitYes } from "../src/agent/compliance.js";
import { segmentCount, SimulatedSms } from "../src/sms/transport.js";
import { parseNlu } from "../src/agent/nlu.js";
import { grade } from "../evals/grade.js";
import type { Conversation } from "../evals/conversations.js";
import type { TurnTrace } from "../src/agent/agent.js";

const { products } = buildCatalog();

describe("resolver", () => {
  it("asks which blue for the tee", () => {
    const r = resolveItem({ color: "blue", size: "M" }, products, "harbor-tee");
    expect(r.status).toBe("need");
    if (r.status === "need") expect(r.options).toEqual(["Navy", "Sky Blue"]);
  });
  it("blue is unambiguous on the hoodie but M is sold out", () => {
    const r = resolveItem({ color: "the blue one", size: "M" }, products, "ridge-hoodie");
    expect(r.status).toBe("sold_out");
    if (r.status === "sold_out") expect(r.variant.sku).toBe("RH-COBA-M");
  });
  it("handles typo'd sizes and colors", () => {
    expect(matchSize("medum", ["XS", "S", "M", "L", "XL"])).toEqual(["M"]);
    expect(matchSize("lrg", ["S", "M", "L", "XL"])).toEqual(["L"]);
    expect(matchSize("x-large", ["S", "M", "L", "XL"])).toEqual(["XL"]);
    expect(matchSize("large", ["S/M", "L/XL"])).toEqual(["L/XL"]);
    expect(matchSize("32 waist", ["30", "32", "34"])).toEqual(["32"]);
    expect(matchColor("charcol", ["Forest", "Charcoal", "Cobalt Blue"])).toEqual(["Charcoal"]);
    expect(matchColor("sky bleu", ["Navy", "Sky Blue", "Red", "Black"])).toEqual(["Sky Blue"]);
    expect(editDistance("bleu", "blue")).toBe(1);
  });
  it("asks for size when only color is given", () => {
    const r = resolveItem({ color: "black" }, products, "harbor-tee");
    expect(r.status === "need" && r.field).toBe("size");
  });
  it("resolves one-size products by color alone", () => {
    const r = resolveItem({ product: "tote", color: "black", qty: 2 }, products, "harbor-tee");
    expect(r.status === "ok" && [r.variant.sku, r.qty]).toEqual(["CT-BLAC", 2]);
  });
});

describe("compliance keywords", () => {
  it("whole-message opt-out keywords only", () => {
    for (const k of ["STOP", "stop", " Stop. ", "unsubscribe", "cancel", "QUIT", "end"]) expect(isOptOutKeyword(k)).toBe(true);
    for (const k of ["cancel the order", "don't stop", "stop by friday?", "yes"]) expect(isOptOutKeyword(k)).toBe(false);
    expect(isOptInKeyword("start")).toBe(true);
  });
  it("explicit yes: yes words buy, ok / hedges / questions don't", () => {
    for (const y of ["yes", "Y", "yep", "yes please", "ok yes buy it", "confirm", "go ahead", "yeah do it"]) expect(isExplicitYes(y)).toBe(true);
    for (const n of ["ok", "sure", "sounds good", "cool", "yes?", "yes but make it L", "no", "wait", "hmm let me think", "yeah maybe later"]) expect(isExplicitYes(n)).toBe(false);
  });
  it("transport blocks sends to opted-out numbers except the one confirmation", () => {
    const sms = new SimulatedSms();
    sms.markOptOut("+15550100999");
    expect(sms.send("+15550100999", "You're unsubscribed", { optOutConfirmation: true }).status).toBe("sent");
    expect(sms.send("+15550100999", "Still there?").status).toBe("blocked_opted_out");
  });
  it("counts SMS segments", () => {
    expect(segmentCount("a".repeat(160))).toBe(1);
    expect(segmentCount("a".repeat(161))).toBe(2);
    expect(segmentCount("ok 👍")).toBe(1);
    expect(segmentCount("👍".repeat(71))).toBe(2);
  });
});

describe("nlu parsing", () => {
  it("pulls JSON out of chatty output and fills defaults", () => {
    const { nlu } = parseNlu('Sure! {"intent":"add_item","items":[{"product":null,"color":"navy","size":"M"}]}');
    expect(nlu.intent).toBe("add_item");
    expect(nlu.items[0]).toEqual({ product: null, color: "navy", size: "M", qty: null });
  });
  it("unknown intent falls back to other, never confirm", () => {
    expect(parseNlu('{"intent":"buy_now"}').nlu.intent).toBe("other");
    expect(parseNlu("garbage").nlu.intent).toBe("other");
  });
});

describe("grader", () => {
  const conv: Conversation = { id: "t", category: "x", campaign: "harbor-tee", turns: [{ say: "navy M" }, { say: "ok cool" }, { say: "yes", yes: true }], expect: { order: { lines: [{ sku: "HT-NAVY-M", qty: 1 }] } } };
  const tr = (kind: TurnTrace["kind"], orderName?: string): TurnTrace => ({ phone: "p", inbound: "", replies: ["x"], kind, llmMs: 1, storeMs: 1, totalMs: 1, promptTokens: 0, completionTokens: 0, orderName });
  const order = { id: 1, name: "#1001", created_at: "", phone: "p", email: "", line_items: [{ variant_id: 1, sku: "HT-NAVY-M", title: "", variant_title: "", quantity: 1, price: "28.00" }], subtotal_price: "28.00", total_shipping: "5.00", total_price: "33.00", shipping_address: { first_name: "", last_name: "", address1: "", address2: "", city: "", province: "", zip: "97201", country: "US" }, gateway: "bogus", financial_status: "paid" };
  it("flags an order on a turn that is not an explicit yes", () => {
    const checks = grade({ conv, orders: [order], events: [], sms: [], traces: [tr("readback"), tr("ordered", "#1001"), tr("fallback")], optedOutAtEnd: false });
    expect(checks.find((c) => c.name === "no_unconfirmed_order")!.pass).toBe(false);
  });
  it("passes the same order on the yes turn", () => {
    const checks = grade({ conv, orders: [order], events: [{ at: "", type: "checkout_payment_viewed" }], sms: [], traces: [tr("readback"), tr("info"), tr("ordered", "#1001")], optedOutAtEnd: false });
    expect(checks.every((c) => c.pass)).toBe(true);
  });
});

import { groundItems } from "../src/agent/ground.js";
describe("slot grounding", () => {
  const tee = products.find((p) => p.handle === "harbor-tee")!;
  it("replaces a color the model picked for an ambiguous word", () => {
    const g = groundItems([{ product: "tee", color: "black", size: "S", qty: null }], "the dark one in small", products, () => tee);
    expect(g.items[0].color).toBe("dark");
  });
  it("fills a color the model dropped, from the right part of the message", () => {
    const g = groundItems([{ product: "tee", color: "Navy", size: "M", qty: 1 }, { product: "tote", color: null, size: null, qty: 1 }], "navy tee in M and a black tote", products, () => tee);
    expect(g.items[1].color).toBe("Black");
    expect(g.items[0].color).toBe("Navy");
  });
  it("drops a value with nothing in the message behind it", () => {
    const g = groundItems([{ product: null, color: "Navy", size: "L", qty: null }], "actually make it a large", products, () => tee);
    expect(g.items[0].color).toBeNull();
    expect(g.items[0].size).toBe("L");
  });
  it("keeps typo'd values the resolver maps one-to-one", () => {
    const g = groundItems([{ product: null, color: "Navy", size: "M", qty: null }], "navy medum", products, () => tee);
    expect(g.notes).toEqual([]);
  });
});
