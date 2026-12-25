// Store adapter: catalog over HTTP, cart + checkout driven in a real browser
// with Playwright (the way an agent has to work against a hosted checkout).
//
// STORE_KIND=mock    (default) the local mock store in ./server.ts
// STORE_KIND=shopify a real Shopify dev store at STORE_URL. Catalog and cart
//                    use Shopify's public storefront endpoints and theme
//                    forms, which are the same shape the mock serves. The
//                    hosted checkout selectors are NOT written yet (needs a
//                    Partner dev store to build against), so placing an order
//                    in this mode throws.

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { ShopifyProduct } from "./catalog.js";
import type { Customer } from "../customers.js";

export interface CheckoutLine { variantId: number; qty: number; handle: string }
export interface CheckoutQuote {
  subtotal: string; shipping: string; total: string; shipTo: string;
  lines: { sku: string; qty: number }[];
}
export type PlaceResult = { ok: true; orderName: string } | { ok: false; error: string };

export class CartError extends Error {}

export interface StoreAdapter {
  kind: "mock" | "shopify";
  baseUrl: string;
  loadCatalog(): Promise<ShopifyProduct[]>;
  prepareCheckout(key: string, lines: CheckoutLine[], customer: Customer): Promise<CheckoutQuote>;
  placeOrder(key: string): Promise<PlaceResult>;
  discard(key: string): Promise<void>;
  close(): Promise<void>;
}

interface Session { ctx: BrowserContext; page: Page; customer: Customer }

export class PlaywrightStore implements StoreAdapter {
  private browser: Browser | null = null;
  private sessions = new Map<string, Session>();
  constructor(public kind: "mock" | "shopify", public baseUrl: string) {}

  async loadCatalog(): Promise<ShopifyProduct[]> {
    const r = await fetch(`${this.baseUrl}/products.json?limit=250`);
    if (!r.ok) throw new Error(`catalog fetch failed: ${r.status}`);
    return ((await r.json()) as { products: ShopifyProduct[] }).products;
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      // PW_CHANNEL=chrome uses an installed Chrome instead of the bundled Chromium.
      this.browser = await chromium.launch({ headless: process.env.HEADED !== "1", channel: process.env.PW_CHANNEL || undefined });
    }
    return this.browser;
  }

  async discard(key: string) {
    const s = this.sessions.get(key);
    if (s) { this.sessions.delete(key); await s.ctx.close().catch(() => {}); }
  }

  async prepareCheckout(key: string, lines: CheckoutLine[], c: Customer): Promise<CheckoutQuote> {
    await this.discard(key);
    const ctx = await (await this.getBrowser()).newContext({ baseURL: this.baseUrl });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    this.sessions.set(key, { ctx, page, customer: c });

    for (const l of lines) {
      await page.goto(`/products/${l.handle}`);
      const form = page.locator('form[action*="/cart/add"]').first();
      await form.locator('select[name="id"]').selectOption(String(l.variantId));
      await form.locator('input[name="quantity"]').fill(String(l.qty));
      await Promise.all([page.waitForLoadState("load"), form.locator('[type="submit"]').first().click()]);
      const err = page.locator(".err");
      if (await err.count()) throw new CartError((await err.first().innerText()).trim());
    }
    if (this.kind === "shopify") {
      throw new Error("STORE_KIND=shopify: cart is built, hosted checkout selectors are not implemented yet");
    }
    await page.goto("/checkout");
    await page.waitForURL(/\/information$/);
    const a = c.address;
    const fields: Record<string, string> = {
      email: c.email, phone: c.phone, firstName: c.firstName, lastName: c.lastName,
      address1: a.address1, address2: a.address2 ?? "", city: a.city, province: a.province, zip: a.zip, country: a.country,
    };
    for (const [k, v] of Object.entries(fields)) await page.fill(`#${k}`, v);
    await page.click("#continue");
    await page.waitForURL(/\/(payment|information)$/);
    if (page.url().endsWith("/information")) throw new CartError((await page.locator(".err").innerText().catch(() => "address rejected")).trim());

    const text = async (sel: string) => (await page.locator(sel).innerText()).trim();
    const quoteLines = await page.locator("#order-summary tr.line").evaluateAll((rows) =>
      rows.map((r) => ({ sku: r.getAttribute("data-sku")!, qty: Number(r.getAttribute("data-qty")) })),
    );
    return {
      subtotal: await text('[data-testid="subtotal"]'),
      shipping: await text('[data-testid="shipping"]'),
      total: await text('[data-testid="total"]'),
      shipTo: (await text("#ship-to")).replace(/^Ship to\s*/, ""),
      lines: quoteLines,
    };
  }

  async placeOrder(key: string): Promise<PlaceResult> {
    const s = this.sessions.get(key);
    if (!s) return { ok: false, error: "no open checkout" };
    const { page, customer } = s;
    if (!page.url().endsWith("/payment")) return { ok: false, error: `checkout not at payment step (${page.url()})` };
    await page.fill("#number", customer.card.number);
    await page.fill("#name", `${customer.firstName} ${customer.lastName}`);
    await page.fill("#expiry", customer.card.expiry);
    await page.fill("#cvv", customer.card.cvv);
    await page.click("#pay");
    await page.waitForURL(/\/(thank_you|payment)$/);
    if (page.url().endsWith("/payment")) {
      const err = (await page.locator("#payment-error").innerText().catch(() => "payment failed")).trim();
      return { ok: false, error: err };
    }
    const orderName = (await page.locator("#order-number").innerText()).trim();
    await this.discard(key);
    return { ok: true, orderName };
  }

  async close() {
    for (const k of [...this.sessions.keys()]) await this.discard(k);
    await this.browser?.close();
    this.browser = null;
  }
}

export function storeFromEnv(defaultUrl: string): StoreAdapter {
  const kind = (process.env.STORE_KIND ?? "mock") as "mock" | "shopify";
  const url = process.env.STORE_URL ?? defaultUrl;
  return new PlaywrightStore(kind, url.replace(/\/$/, ""));
}
