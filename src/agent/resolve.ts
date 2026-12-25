// Deterministic catalog resolution: free text from the NLU step ("the blue
// one", "medum", "sky bleu") -> one Shopify variant, or a reason it can't be
// one yet (needs a color, ambiguous, sold out). Prices and stock always come
// from the catalog, never from the model.

import type { ShopifyProduct, ShopifyVariant } from "../store/catalog.js";

export interface ItemReq { product?: string | null; color?: string | null; size?: string | null; qty?: number | null }

export type Resolution =
  | { status: "ok"; product: ShopifyProduct; variant: ShopifyVariant; qty: number }
  | { status: "need"; field: "product" | "color" | "size"; options: string[]; product?: ShopifyProduct; req: ItemReq }
  | { status: "sold_out"; product: ShopifyProduct; variant: ShopifyVariant; alternatives: string[]; req: ItemReq }
  | { status: "unknown"; field: "product" | "color" | "size"; value: string; options: string[]; product?: ShopifyProduct; req: ItemReq };

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9/ ]+/g, " ").replace(/\s+/g, " ").trim();

/** Damerau-Levenshtein (optimal string alignment). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
const close = (a: string, b: string) => {
  if (a === b) return true;
  const limit = Math.min(a.length, b.length) <= 3 ? 0 : Math.min(a.length, b.length) <= 5 ? 1 : 2;
  return editDistance(a, b) <= limit;
};

const PRODUCT_WORDS: Record<string, string[]> = {
  "harbor-tee": ["tee", "t shirt", "tshirt", "shirt", "harbor", "harbor tee"],
  "ridge-hoodie": ["hoodie", "hoody", "sweatshirt", "ridge", "ridge hoodie", "pullover"],
  "canvas-tote": ["tote", "bag", "canvas", "canvas tote", "tote bag"],
  "trail-socks": ["socks", "sock", "trail socks", "trail"],
  "fleece-beanie": ["beanie", "hat", "fleece beanie", "toque"],
  "coastal-shorts": ["shorts", "short", "coastal shorts", "chino shorts"],
};

const COLOR_FAMILIES: Record<string, string[]> = {
  blue: ["navy", "sky blue", "cobalt blue"],
  grey: ["charcoal", "grey"],
  gray: ["charcoal", "grey"],
  green: ["forest", "olive"],
  red: ["red", "rust"],
  orange: ["rust"],
  beige: ["khaki", "natural"],
  tan: ["khaki"],
  white: ["natural"],
  cream: ["natural"],
  dark: ["navy", "black", "charcoal"],
};

const SIZE_WORDS: Record<string, string> = {
  xs: "XS", "x small": "XS", "extra small": "XS", xsmall: "XS",
  s: "S", sm: "S", small: "S", sml: "S",
  m: "M", md: "M", med: "M", medium: "M",
  l: "L", lg: "L", lrg: "L", large: "L",
  xl: "XL", "x large": "XL", "extra large": "XL", xlarge: "XL",
};
const SIZE_LONG = ["small", "medium", "large", "xlarge", "extra small", "extra large"];

export function findProduct(text: string, products: ShopifyProduct[]): ShopifyProduct[] {
  const t = norm(text).replace(/^(the|a|an|that|this|those|some)\s+/, "");
  if (!t) return [];
  const exact = products.filter((p) => norm(p.title) === t || p.handle === t);
  if (exact.length) return exact;
  const hits = new Set<ShopifyProduct>();
  const tokens = t.split(" ");
  for (const p of products) {
    const words = PRODUCT_WORDS[p.handle] ?? [norm(p.title)];
    for (const w of words) {
      if (t.includes(w) || tokens.some((tok) => tok.length > 3 && close(tok, w))) hits.add(p);
    }
  }
  return [...hits];
}

function sizeOptionName(p: ShopifyProduct) { return p.options.find((o) => o.position === 2)?.name ?? null; }

export function matchColor(text: string, values: string[]): string[] {
  let t = norm(text).replace(/\b(the|one|color|colour|in)\b/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const vals = values.map((v) => ({ v, n: norm(v) }));
  const exact = vals.filter((x) => x.n === t);
  if (exact.length) return exact.map((x) => x.v);
  const typo = vals.filter((x) => close(t, x.n));
  if (typo.length) return typo.map((x) => x.v);
  // token match ("sky" -> "Sky Blue", "blue" -> any value containing blue) plus color families
  const out = new Set<string>();
  for (const tok of t.split(" ")) {
    for (const x of vals) if (x.n.split(" ").some((w) => w === tok || close(tok, w))) out.add(x.v);
    const fam = COLOR_FAMILIES[tok];
    if (fam) for (const x of vals) if (fam.includes(x.n)) out.add(x.v);
  }
  return values.filter((v) => out.has(v)); // keep catalog order
}

export function matchSize(text: string, values: string[]): string[] {
  let t = norm(String(text)).replace(/\b(size|sz|in|a|an|waist|inch|inches|in\.)\b/g, " ").replace(/\s+/g, " ").trim();
  t = t.replace(/^x /, "x ").replace(/-/g, " ");
  if (!t) return [];
  const direct = values.filter((v) => norm(v) === t);
  if (direct.length) return direct;
  // waist sizes like "32in", "32 waist"
  const num = /^(\d{2})\s*(in|w)?$/.exec(t);
  if (num) return values.filter((v) => v === num[1]);
  let letter = SIZE_WORDS[t] ?? SIZE_WORDS[t.replace(/ /g, "")];
  if (!letter) {
    const long = SIZE_LONG.find((w) => close(t.replace(/ /g, ""), w.replace(/ /g, "")));
    if (long) letter = SIZE_WORDS[long];
  }
  if (!letter) return [];
  const exact = values.filter((v) => v === letter);
  if (exact.length) return exact;
  // compound sizes like "S/M", "L/XL"
  return values.filter((v) => v.split("/").includes(letter!));
}

const availableValues = (p: ShopifyProduct, pos: 1 | 2, filter?: { pos: 1 | 2; value: string }) =>
  [...new Set(p.variants.filter((v) => v.available && (!filter || (filter.pos === 1 ? v.option1 : v.option2) === filter.value)).map((v) => (pos === 1 ? v.option1 : v.option2)!))];

export function resolveItem(req: ItemReq, products: ShopifyProduct[], focusHandle: string | null): Resolution {
  const qty = Math.max(1, Math.min(10, Math.round(Number(req.qty ?? 1)) || 1));
  // 1. product
  let product: ShopifyProduct | undefined;
  if (req.product && norm(req.product)) {
    const hits = findProduct(req.product, products);
    if (hits.length === 1) product = hits[0];
    else if (hits.length > 1) return { status: "need", field: "product", options: hits.map((p) => p.title), req };
    else {
      // "the blue one" style references land here when the model puts them in product
      const focus = products.find((p) => p.handle === focusHandle);
      if (focus && /\b(one|it|that|this)\b/.test(norm(req.product))) product = focus;
      else return { status: "unknown", field: "product", value: req.product, options: products.map((p) => p.title), req };
    }
  } else {
    product = products.find((p) => p.handle === focusHandle);
    if (!product) return { status: "need", field: "product", options: products.map((p) => p.title), req };
  }

  // 2. color
  const colors = product.options[0].values;
  let color: string | undefined;
  if (req.color && norm(req.color)) {
    const hits = matchColor(req.color, colors);
    if (hits.length === 1) color = hits[0];
    else if (hits.length > 1) return { status: "need", field: "color", options: hits, product, req };
    else return { status: "unknown", field: "color", value: req.color, options: availableValues(product, 1), product, req };
  } else if (colors.length === 1) color = colors[0];
  else return { status: "need", field: "color", options: colors, product, req };

  // 3. size
  const sizeName = sizeOptionName(product);
  let size: string | null = null;
  if (sizeName) {
    const sizes = product.options[1].values;
    if (req.size && norm(String(req.size))) {
      const hits = matchSize(String(req.size), sizes);
      if (hits.length === 1) size = hits[0];
      else if (hits.length > 1) return { status: "need", field: "size", options: hits, product, req };
      else return { status: "unknown", field: "size", value: String(req.size), options: availableValues(product, 2, { pos: 1, value: color }), product, req };
    } else {
      return { status: "need", field: "size", options: availableValues(product, 2, { pos: 1, value: color }), product, req: { ...req, color } };
    }
  }

  const variant = product.variants.find((v) => v.option1 === color && (sizeName ? v.option2 === size : true))!;
  if (!variant.available) {
    const sameColor = availableValues(product, 2, { pos: 1, value: color });
    const sameSize = size ? availableValues(product, 1, { pos: 2, value: size }) : availableValues(product, 1);
    const alternatives = sizeName ? [...sameColor.map((s) => `${color} / ${s}`), ...sameSize.map((c) => `${c} / ${size}`)] : sameSize;
    return { status: "sold_out", product, variant, alternatives, req: { ...req, color, size } };
  }
  return { status: "ok", product, variant, qty };
}
