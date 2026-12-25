// Seed catalog for the mock store, built in the same shape Shopify's public
// /products.json returns (products -> options -> variants with option1/option2,
// string prices, `available`). Inventory is store-side only, like on Shopify.

export interface ShopifyVariant {
  id: number;
  product_id: number;
  title: string; // "Navy / M"
  option1: string | null;
  option2: string | null;
  option3: string | null;
  sku: string;
  price: string; // "28.00"
  available: boolean;
}

export interface ShopifyOption {
  name: string;
  position: number;
  values: string[];
}

export interface ShopifyProduct {
  id: number;
  title: string;
  handle: string;
  vendor: string;
  product_type: string;
  body_html: string;
  tags: string[];
  options: ShopifyOption[];
  variants: ShopifyVariant[];
}

interface Seed {
  id: number;
  title: string;
  handle: string;
  type: string;
  price: string;
  skuPrefix: string;
  colors: string[];
  sizes: string[] | null; // null = one size (no Size option)
  sizeLabel?: string;
  soldOut: string[]; // "Color/Size" or "Color" keys with zero stock
  body: string;
}

const SEEDS: Seed[] = [
  {
    id: 1001, title: "Harbor Tee", handle: "harbor-tee", type: "T-Shirt", price: "28.00", skuPrefix: "HT",
    colors: ["Navy", "Sky Blue", "Red", "Black"], sizes: ["XS", "S", "M", "L", "XL"],
    soldOut: ["Red/L", "Sky Blue/XL"], body: "Heavyweight cotton tee.",
  },
  {
    id: 1002, title: "Ridge Hoodie", handle: "ridge-hoodie", type: "Hoodie", price: "64.00", skuPrefix: "RH",
    colors: ["Forest", "Charcoal", "Cobalt Blue"], sizes: ["S", "M", "L", "XL"],
    soldOut: ["Cobalt Blue/M", "Forest/S"], body: "Brushed fleece pullover hoodie.",
  },
  {
    id: 1003, title: "Canvas Tote", handle: "canvas-tote", type: "Bag", price: "22.00", skuPrefix: "CT",
    colors: ["Natural", "Black"], sizes: null, soldOut: [], body: "12oz canvas tote.",
  },
  {
    id: 1004, title: "Trail Socks 3-Pack", handle: "trail-socks", type: "Socks", price: "18.00", skuPrefix: "TS",
    colors: ["Grey", "Olive"], sizes: ["S/M", "L/XL"], soldOut: [], body: "Merino blend, three pairs.",
  },
  {
    id: 1005, title: "Fleece Beanie", handle: "fleece-beanie", type: "Hat", price: "24.00", skuPrefix: "FB",
    colors: ["Rust", "Navy"], sizes: null, soldOut: ["Navy"], body: "Recycled fleece beanie.",
  },
  {
    id: 1006, title: "Coastal Shorts", handle: "coastal-shorts", type: "Shorts", price: "42.00", skuPrefix: "CS",
    colors: ["Khaki", "Navy"], sizes: ["30", "32", "34", "36"], sizeLabel: "Waist",
    soldOut: ["Khaki/34"], body: "Quick-dry chino shorts.",
  },
];

function skuPart(s: string): string {
  return s.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4);
}

export interface SeedCatalog {
  products: ShopifyProduct[];
  inventory: Map<number, number>; // variant id -> stock
}

export function buildCatalog(): SeedCatalog {
  const products: ShopifyProduct[] = [];
  const inventory = new Map<number, number>();
  for (const s of SEEDS) {
    const options: ShopifyOption[] = [{ name: "Color", position: 1, values: s.colors }];
    if (s.sizes) options.push({ name: s.sizeLabel ?? "Size", position: 2, values: s.sizes });
    const variants: ShopifyVariant[] = [];
    let n = 1;
    for (const color of s.colors) {
      for (const size of s.sizes ?? [null]) {
        const id = s.id * 100 + n++;
        const key = size ? `${color}/${size}` : color;
        const out = s.soldOut.includes(key);
        inventory.set(id, out ? 0 : 25);
        variants.push({
          id,
          product_id: s.id,
          title: size ? `${color} / ${size}` : color,
          option1: color,
          option2: size,
          option3: null,
          sku: size ? `${s.skuPrefix}-${skuPart(color)}-${skuPart(size)}` : `${s.skuPrefix}-${skuPart(color)}`,
          price: s.price,
          available: !out,
        });
      }
    }
    products.push({
      id: s.id, title: s.title, handle: s.handle, vendor: "Harbor Supply", product_type: s.type,
      body_html: `<p>${s.body}</p>`, tags: [], options, variants,
    });
  }
  return { products, inventory };
}

export const SHIPPING_FLAT = 5;
export const FREE_SHIPPING_OVER = 75;
