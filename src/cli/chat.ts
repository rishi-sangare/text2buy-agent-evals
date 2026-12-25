// Text the agent from your terminal. Each line you type goes through the
// Twilio-shaped webhook like an inbound SMS would.
//   npm run chat              (campaign: Harbor Tee)
//   npm run chat -- ridge-hoodie

import readline from "node:readline";
import { startStack } from "../gateway.js";
import { phoneSend } from "../sms/transport.js";

const handle = process.argv[2] ?? "harbor-tee";
const phone = "+15550123456";
const stack = await startStack();
const product = (await stack.store.loadCatalog()).find((p) => p.handle === handle)!;
const campaign = `Harbor Supply: The ${product.title} is here in ${product.options[0].values.join(", ")}. $${product.variants[0].price}. Reply with color + size to buy. Reply STOP to opt out.`;
stack.agent.startCampaign(phone, handle, campaign);
console.log(`store: ${stack.mock?.url ?? process.env.STORE_URL}  webhook: ${stack.webhook.url}\n`);
console.log(`< ${campaign}`);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const prompt = () => process.stdout.write("> ");
prompt();
for await (const line of rl) {
  if (line === "/quit") break;
  if (!process.stdin.isTTY) console.log(line);
  const t = performance.now();
  const replies = await phoneSend(stack.webhook.url, phone, stack.sms.brandNumber, line);
  for (const r of replies) console.log(`< ${r}`);
  if (!replies.length) console.log("  (no reply)");
  console.log(`  [${Math.round(performance.now() - t)} ms]`);
  prompt();
}
rl.close();
await stack.close();
