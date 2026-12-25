// Shopper profiles. In a real Text to Buy setup the shopper opted in once on
// the brand's site, so the brand already has their address and a vaulted card.
// Here the "vaulted card" is the Bogus Gateway test number "1". All people and
// addresses below are made up; phone numbers use the fictional 555-01xx range.

export interface Address { address1: string; address2?: string; city: string; province: string; zip: string; country: string }
export interface Customer {
  phone: string; email: string; firstName: string; lastName: string;
  address: Address;
  card: { number: string; last4: string; expiry: string; cvv: string };
}

const STREETS = ["12 Elm St", "48 Alder Ave", "301 Pine Rd", "77 Birch Ln", "9 Cedar Ct", "150 Maple Dr"];
const CITIES: [string, string, string][] = [
  ["Portland", "OR", "97201"], ["Austin", "TX", "78701"], ["Denver", "CO", "80202"],
  ["Columbus", "OH", "43215"], ["Raleigh", "NC", "27601"], ["Tucson", "AZ", "85701"],
];
const FIRST = ["Jamie", "Alex", "Sam", "Riley", "Jordan", "Casey", "Morgan", "Taylor"];
const LAST = ["Rivera", "Chen", "Patel", "Okafor", "Novak", "Silva", "Kim", "Moreau"];

export function customerFor(phone: string): Customer {
  const n = Number(phone.replace(/\D/g, "").slice(-4)) || 0;
  const [city, province, zip] = CITIES[n % CITIES.length];
  const first = FIRST[n % FIRST.length];
  const last = LAST[(n >> 1) % LAST.length];
  return {
    phone, email: `${first.toLowerCase()}.${last.toLowerCase()}${n}@example.com`, firstName: first, lastName: last,
    address: { address1: STREETS[n % STREETS.length], city, province, zip, country: "US" },
    card: { number: "1", last4: "4242", expiry: "12/30", cvv: "123" },
  };
}
