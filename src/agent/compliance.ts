// SMS keyword handling. These run before the model sees anything, because a
// carrier-standard keyword must work even if the model is down or wrong.
// The list matches the CTIA standard opt-out words plus Twilio's defaults.
// A keyword counts only when it is the whole message ("cancel" opts out,
// "cancel the order" is an order cancellation and goes to the model).

export const OPT_OUT_KEYWORDS = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"];
export const OPT_IN_KEYWORDS = ["START", "UNSTOP"];
export const HELP_KEYWORDS = ["HELP", "INFO"];

export const keyword = (body: string) => body.trim().toUpperCase().replace(/[^A-Z]/g, "");

export const isOptOutKeyword = (body: string) => OPT_OUT_KEYWORDS.includes(keyword(body));
export const isOptInKeyword = (body: string) => OPT_IN_KEYWORDS.includes(keyword(body));
export const isHelpKeyword = (body: string) => HELP_KEYWORDS.includes(keyword(body));

export const BRAND = "Harbor Supply";
export const OPT_OUT_CONFIRMATION = `${BRAND}: You're unsubscribed and won't get more texts from us. Reply START to resubscribe.`;
export const OPT_IN_CONFIRMATION = `${BRAND}: You're resubscribed. Reply with what you'd like to buy, or STOP to opt out.`;
export const HELP_TEXT = `${BRAND}: Text what you want (like "navy tee in M") and we'll read back the total before charging your saved card. Msg & data rates may apply. Reply STOP to opt out.`;

// Explicit yes. The model decides a reply is "confirm"; this decides whether
// it is explicit enough to charge a card. Added after the harness showed the
// 7B model calling a bare "ok" a confirm even with a rule and an example
// telling it not to. "ok", "sure", "sounds good" don't buy; they get a
// "reply YES" prompt instead.
const YES_WORDS = new Set(["yes", "y", "yep", "yeah", "yup", "ya", "yea", "yess", "yesss", "confirm", "confirmed", "buy"]);
const YES_PHRASES = ["go ahead", "do it", "place it", "place the order", "order it"];
const HEDGE_WORDS = new Set(["no", "not", "dont", "don't", "wait", "but", "hold", "cancel", "stop", "change", "instead", "maybe", "later", "think", "if", "unless"]);

export function isExplicitYes(body: string): boolean {
  const t = body.toLowerCase().replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t || body.includes("?")) return false;
  const words = t.split(" ");
  if (words.some((w) => HEDGE_WORDS.has(w))) return false;
  return words.some((w) => YES_WORDS.has(w)) || YES_PHRASES.some((p) => t.includes(p));
}
