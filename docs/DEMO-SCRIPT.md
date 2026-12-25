# Demo script (about 90 seconds)

A screen recording. Terminal on the left, browser on the right. Say it in your own words; the lines below are a guide.

Before recording:
- start the model server (`uvx --from mlx-lm mlx_lm.server --model mlx-community/Qwen2.5-7B-Instruct-4bit --port 8100`) and make one warm-up call
- `HEADED=1 PW_CHANNEL=chrome npm run chat` in the terminal (this opens a visible Chrome for the checkout)
- browser tab 1: `http://127.0.0.1:18510/admin/api/2025-01/orders.json`
- browser tab 2: the PR on GitHub, with its two CI runs (red, then green)
- tab 3: `evals/results/REPORT.md` on GitHub

---

**0:00 to 0:10**: the terminal, with the campaign text showing.

"This is a Text to Buy agent. A shopper got this campaign text and replies like a person would. The store is a local mock with Shopify-shaped pages, and the SMS is simulated, but the checkout runs in a real browser."

**0:10 to 0:40**: type the shopper's side.

- `the blue one in M` → it asks "Navy or Sky Blue?" (the tee comes in two blues)
- `sky blue` → the read-back: item, $28 + $5 shipping = $33, the address, card ending 4242. The Chrome window fills the checkout while it does this.
- `ok` → "To place this order for $33.00, reply YES."

"A bare 'ok' doesn't buy anything. That one's on purpose, I'll come back to it."

- `yes` → order #1001. Switch to tab 1 and refresh: the order is there with SKU HT-SKYB-M.

**0:40 to 1:05**: the report (tab 3), then the run history table in the README.

"Every push runs 30 scripted conversations: ambiguous variants, sold out, typos, two items, address changes, STOP and 'cancel', a prompt injection. Each one is graded from the store's orders and the SMS log, not from what the agent says it did. The first run caught the injection text buying a $33 tee. Later, a bare 'ok' bought one too, with a prompt that said 'ok' isn't a yes. So that check lives in code now."

**1:05 to 1:25**: the PR (tab 2).

"This PR makes one prompt edit that sounds reasonable: fold opt-out into decline, fewer intents for a small model. CI goes red. 'Please stop texting me' got a cheerful reply, and the number stayed subscribed. Revert it and it's green again."

**1:25 to 1:30**

"Next would be the real Shopify checkout selectors and a Twilio number in front of the same webhook. The gate stays the same."
