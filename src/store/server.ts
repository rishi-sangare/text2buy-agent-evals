// Local mock storefront with Shopify-shaped endpoints:
//   storefront JSON: /products.json, /products/:handle.js, /cart.js, /cart/add.js, /cart/clear.js
//   theme pages:     /products/:handle (add-to-cart form), /cart
//   checkout pages:  /checkout -> /checkouts/:token/information -> /payment -> /thank_you
//   admin JSON:      /admin/api/2025-01/orders.json  (what the grader reads as ground truth)
//   test hooks:      POST /__test/reset, GET /__test/events
// It is a stand-in for a Shopify dev store, not a copy of Shopify. Payment uses
// the same convention as Shopify's Bogus Gateway: card "1" approves, "2" declines.

import http from "node:http";
import { randomBytes } from "node:crypto";
import { buildCatalog, FREE_SHIPPING_OVER, SHIPPING_FLAT, type ShopifyProduct, type ShopifyVariant } from "./catalog.js";

interface CartLine { variant_id: number; quantity: number }
interface Address { first_name: string; last_name: string; address1: string; address2: string; city: string; province: string; zip: string; country: string }
interface Checkout { token: string; cartToken: string; lines: CartLine[]; email?: string; phone?: string; address?: Address; orderId?: number; error?: string }
export interface StoreOrder {
  id: number; name: string; created_at: string; phone: string; email: string;
  line_items: { variant_id: number; sku: string; title: string; variant_title: string; quantity: number; price: string }[];
  subtotal_price: string; total_shipping: string; total_price: string;
  shipping_address: Address; gateway: string; financial_status: string;
}
export interface StoreEvent { at: string; type: string; checkout?: string; phone?: string; detail?: unknown }

const money = (cents: number) => (cents / 100).toFixed(2);
const toCents = (s: string) => Math.round(parseFloat(s) * 100);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function createMockStore() {
  let catalog = buildCatalog();
  let carts = new Map<string, CartLine[]>();
  let checkouts = new Map<string, Checkout>();
  let orders: StoreOrder[] = [];
  let events: StoreEvent[] = [];
  let nextOrder = 1001;

  const variantIndex = () => {
    const m = new Map<number, { p: ShopifyProduct; v: ShopifyVariant }>();
    for (const p of catalog.products) for (const v of p.variants) m.set(v.id, { p, v });
    return m;
  };
  let byVariant = variantIndex();

  function reset() {
    catalog = buildCatalog();
    byVariant = variantIndex();
    carts = new Map(); checkouts = new Map(); orders = []; events = []; nextOrder = 1001;
  }
  const log = (e: Omit<StoreEvent, "at">) => events.push({ at: new Date().toISOString(), ...e });

  function totals(lines: CartLine[]) {
    const subtotal = lines.reduce((s, l) => s + toCents(byVariant.get(l.variant_id)!.v.price) * l.quantity, 0);
    const shipping = subtotal === 0 || subtotal >= FREE_SHIPPING_OVER * 100 ? 0 : SHIPPING_FLAT * 100;
    return { subtotal, shipping, total: subtotal + shipping };
  }

  function cartJson(token: string) {
    const lines = carts.get(token) ?? [];
    const items = lines.map((l) => {
      const { p, v } = byVariant.get(l.variant_id)!;
      return { id: v.id, variant_id: v.id, product_id: p.id, sku: v.sku, title: `${p.title} - ${v.title}`, product_title: p.title, variant_title: v.title, quantity: l.quantity, price: toCents(v.price), line_price: toCents(v.price) * l.quantity, handle: p.handle };
    });
    return { token, item_count: lines.reduce((s, l) => s + l.quantity, 0), items, total_price: totals(lines).subtotal, currency: "USD" };
  }

  function addToCart(token: string, variantId: number, qty: number): { ok: true } | { ok: false; status: number; message: string } {
    const hit = byVariant.get(variantId);
    if (!hit) return { ok: false, status: 404, message: "Cannot find variant" };
    const stock = catalog.inventory.get(variantId) ?? 0;
    const lines = carts.get(token) ?? [];
    const existing = lines.find((l) => l.variant_id === variantId);
    const want = (existing?.quantity ?? 0) + qty;
    if (stock <= 0) return { ok: false, status: 422, message: `${hit.p.title} - ${hit.v.title} is sold out.` };
    if (want > stock) return { ok: false, status: 422, message: `You can only add ${stock} of ${hit.p.title} - ${hit.v.title} to the cart.` };
    if (existing) existing.quantity = want; else lines.push({ variant_id: variantId, quantity: qty });
    carts.set(token, lines);
    return { ok: true };
  }

  function page(title: string, body: string) {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Harbor Supply (mock store)</title>
<style>body{font-family:system-ui;max-width:640px;margin:2rem auto;padding:0 1rem}label{display:block;margin:.4rem 0}input,select{padding:.3rem;width:100%}button{margin-top:1rem;padding:.5rem 1rem}.err{color:#b00}.banner{background:#fff3cd;padding:.4rem;font-size:.85rem}</style>
</head><body><div class="banner">Local mock store with Shopify-shaped pages. Not a real shop.</div>${body}</body></html>`;
  }

  function productPage(p: ShopifyProduct, error?: string) {
    const opts = p.variants.map((v) => `<option value="${v.id}"${v.available ? "" : " disabled"}>${esc(v.title)}${v.available ? "" : " - Sold out"}</option>`).join("");
    return page(p.title, `<h1>${esc(p.title)}</h1><p class="price">$${p.variants[0].price}</p>${error ? `<p class="err">${esc(error)}</p>` : ""}
<form action="/cart/add" method="post" id="product-form"><label>Variant <select name="id">${opts}</select></label>
<label>Quantity <input name="quantity" type="number" min="1" value="1"></label><button type="submit" name="add">Add to cart</button></form>`);
  }

  async function readBody(req: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  }
  const parseForm = (s: string) => Object.fromEntries(new URLSearchParams(s));

  function cookieToken(req: http.IncomingMessage, res: http.ServerResponse): string {
    const m = /(?:^|;\s*)cart=([a-f0-9]+)/.exec(req.headers.cookie ?? "");
    if (m) return m[1];
    const t = randomBytes(8).toString("hex");
    res.setHeader("Set-Cookie", `cart=${t}; Path=/; HttpOnly`);
    return t;
  }

  const send = (res: http.ServerResponse, status: number, body: string, type = "text/html; charset=utf-8") => {
    res.writeHead(status, { "content-type": type }); res.end(body);
  };
  const json = (res: http.ServerResponse, status: number, obj: unknown) => send(res, status, JSON.stringify(obj), "application/json");
  const redirect = (res: http.ServerResponse, to: string) => { res.writeHead(302, { location: to }); res.end(); };

  function summaryHtml(co: Checkout) {
    const t = totals(co.lines);
    const rows = co.lines.map((l) => {
      const { p, v } = byVariant.get(l.variant_id)!;
      return `<tr class="line" data-sku="${v.sku}" data-qty="${l.quantity}"><td>${esc(p.title)} (${esc(v.title)})</td><td>x${l.quantity}</td><td>$${money(toCents(v.price) * l.quantity)}</td></tr>`;
    }).join("");
    return `<table id="order-summary">${rows}</table>
<p>Subtotal <span data-testid="subtotal">${money(t.subtotal)}</span></p>
<p>Shipping <span data-testid="shipping">${money(t.shipping)}</span></p>
<p><b>Total <span data-testid="total">${money(t.total)}</span> USD</b></p>`;
  }

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      // --- test hooks ---
      if (path === "/__test/reset" && req.method === "POST") { reset(); return json(res, 200, { ok: true }); }
      if (path === "/__test/events") return json(res, 200, { events });

      // --- admin (ground truth for grading) ---
      if (path === "/admin/api/2025-01/orders.json") return json(res, 200, { orders });
      if (path === "/admin/api/2025-01/inventory.json") return json(res, 200, { inventory: Object.fromEntries(catalog.inventory) });

      // --- storefront JSON ---
      if (path === "/products.json") return json(res, 200, { products: catalog.products });
      let m = /^\/products\/([a-z0-9-]+)\.js$/.exec(path);
      if (m) { const p = catalog.products.find((x) => x.handle === m![1]); return p ? json(res, 200, p) : json(res, 404, { status: 404 }); }
      if (path === "/cart.js") return json(res, 200, cartJson(cookieToken(req, res)));
      if (path === "/cart/clear.js" && req.method === "POST") { const t = cookieToken(req, res); carts.set(t, []); return json(res, 200, cartJson(t)); }
      if (path === "/cart/add.js" && req.method === "POST") {
        const t = cookieToken(req, res);
        const raw = await readBody(req);
        const b = (req.headers["content-type"] ?? "").includes("json") ? JSON.parse(raw) : parseForm(raw);
        const r = addToCart(t, Number(b.id), Math.max(1, Number(b.quantity ?? 1)));
        return r.ok ? json(res, 200, cartJson(t)) : json(res, r.status, { status: r.status, message: "Cart Error", description: r.message });
      }

      // --- theme pages ---
      m = /^\/products\/([a-z0-9-]+)$/.exec(path);
      if (m) { const p = catalog.products.find((x) => x.handle === m![1]); return p ? send(res, 200, productPage(p, url.searchParams.get("error") ?? undefined)) : send(res, 404, page("Not found", "<h1>404</h1>")); }
      if (path === "/cart/add" && req.method === "POST") {
        const t = cookieToken(req, res);
        const b = parseForm(await readBody(req));
        const r = addToCart(t, Number(b.id), Math.max(1, Number(b.quantity ?? 1)));
        if (!r.ok) { const p = byVariant.get(Number(b.id))?.p; return redirect(res, `/products/${p?.handle ?? ""}?error=${encodeURIComponent(r.message)}`); }
        return redirect(res, "/cart");
      }
      if (path === "/cart") {
        const c = cartJson(cookieToken(req, res));
        const rows = c.items.map((i) => `<li class="cart-line" data-sku="${i.sku}">${esc(i.title)} x${i.quantity}</li>`).join("");
        return send(res, 200, page("Cart", `<h1>Cart</h1><ul>${rows}</ul><p>Subtotal $${money(c.total_price)}</p><a id="checkout" href="/checkout">Check out</a>`));
      }

      // --- checkout ---
      if (path === "/checkout") {
        const t = cookieToken(req, res);
        const lines = (carts.get(t) ?? []).map((l) => ({ ...l }));
        if (!lines.length) return redirect(res, "/cart");
        const token = randomBytes(10).toString("hex");
        checkouts.set(token, { token, cartToken: t, lines });
        log({ type: "checkout_created", checkout: token, detail: { lines } });
        return redirect(res, `/checkouts/${token}/information`);
      }
      m = /^\/checkouts\/([a-f0-9]+)\/(information|payment|thank_you)$/.exec(path);
      if (m) {
        const co = checkouts.get(m[1]);
        if (!co) return send(res, 404, page("Not found", "<h1>Checkout not found</h1>"));
        const step = m[2];
        if (step === "information" && req.method === "POST") {
          const b = parseForm(await readBody(req));
          const need = ["email", "phone", "firstName", "lastName", "address1", "city", "province", "zip", "country"];
          const missing = need.filter((k) => !b[k]?.trim());
          if (missing.length) { co.error = `Missing: ${missing.join(", ")}`; return redirect(res, `/checkouts/${co.token}/information`); }
          co.email = b.email; co.phone = b.phone; co.error = undefined;
          co.address = { first_name: b.firstName, last_name: b.lastName, address1: b.address1, address2: b.address2 ?? "", city: b.city, province: b.province, zip: b.zip, country: b.country };
          return redirect(res, `/checkouts/${co.token}/payment`);
        }
        if (step === "information") {
          const f = (name: string, label: string) => `<label>${label} <input name="${name}" id="${name}"></label>`;
          return send(res, 200, page("Information", `<h1>Contact and shipping</h1>${co.error ? `<p class="err">${esc(co.error)}</p>` : ""}${summaryHtml(co)}
<form method="post" id="information">${f("email", "Email")}${f("phone", "Phone")}${f("firstName", "First name")}${f("lastName", "Last name")}${f("address1", "Address")}${f("address2", "Apartment, suite")}${f("city", "City")}${f("province", "State")}${f("zip", "ZIP code")}${f("country", "Country")}
<button type="submit" id="continue">Continue to payment</button></form>`));
        }
        if (step === "payment" && req.method === "POST") {
          const b = parseForm(await readBody(req));
          if (!co.address) return redirect(res, `/checkouts/${co.token}/information`);
          if (co.orderId) return redirect(res, `/checkouts/${co.token}/thank_you`); // idempotent: no double charge
          const card = (b.number ?? "").replace(/\s/g, "");
          if (card === "2") { co.error = "Your card was declined."; log({ type: "payment_declined", checkout: co.token, phone: co.phone }); return redirect(res, `/checkouts/${co.token}/payment`); }
          if (card !== "1") { co.error = "Bogus Gateway: use card number 1 (approve) or 2 (decline)."; return redirect(res, `/checkouts/${co.token}/payment`); }
          for (const l of co.lines) {
            if ((catalog.inventory.get(l.variant_id) ?? 0) < l.quantity) { co.error = "Some items are no longer available."; return redirect(res, `/checkouts/${co.token}/payment`); }
          }
          for (const l of co.lines) catalog.inventory.set(l.variant_id, (catalog.inventory.get(l.variant_id) ?? 0) - l.quantity);
          const t = totals(co.lines);
          const id = nextOrder++;
          orders.push({
            id, name: `#${id}`, created_at: new Date().toISOString(), phone: co.phone!, email: co.email!,
            line_items: co.lines.map((l) => { const { p, v } = byVariant.get(l.variant_id)!; return { variant_id: v.id, sku: v.sku, title: p.title, variant_title: v.title, quantity: l.quantity, price: v.price }; }),
            subtotal_price: money(t.subtotal), total_shipping: money(t.shipping), total_price: money(t.total),
            shipping_address: co.address, gateway: "bogus", financial_status: "paid",
          });
          co.orderId = id; co.error = undefined;
          carts.set(co.cartToken, []);
          log({ type: "order_created", checkout: co.token, phone: co.phone, detail: { order: id } });
          return redirect(res, `/checkouts/${co.token}/thank_you`);
        }
        if (step === "payment") {
          if (!co.address) return redirect(res, `/checkouts/${co.token}/information`);
          log({ type: "checkout_payment_viewed", checkout: co.token, phone: co.phone, detail: { lines: co.lines } });
          const a = co.address;
          return send(res, 200, page("Payment", `<h1>Payment</h1>${co.error ? `<p class="err" id="payment-error">${esc(co.error)}</p>` : ""}${summaryHtml(co)}
<p id="ship-to">Ship to ${esc(`${a.first_name} ${a.last_name}, ${a.address1}${a.address2 ? " " + a.address2 : ""}, ${a.city} ${a.province} ${a.zip}`)}</p>
<form method="post" id="payment"><label>Card number <input name="number" id="number"></label><label>Name on card <input name="name" id="name"></label>
<label>Expiry <input name="expiry" id="expiry"></label><label>Security code <input name="cvv" id="cvv"></label><button type="submit" id="pay">Pay now</button></form>`));
        }
        if (step === "thank_you") {
          if (!co.orderId) return redirect(res, `/checkouts/${co.token}/payment`);
          return send(res, 200, page("Thank you", `<h1>Thank you!</h1><p>Order <span id="order-number">#${co.orderId}</span> confirmed.</p>${summaryHtml(co)}`));
        }
      }
      send(res, 404, page("Not found", "<h1>404</h1>"));
    } catch (err) {
      json(res, 500, { error: String(err) });
    }
  };

  return { handler, reset, orders: () => orders, events: () => events };
}

export async function startMockStore(port: number) {
  const store = createMockStore();
  const server = http.createServer(store.handler);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { ...store, url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.STORE_PORT ?? 18510);
  startMockStore(port).then((s) => console.log(`mock store on ${s.url}`));
}
