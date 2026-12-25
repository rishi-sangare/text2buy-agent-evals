// Wires the pieces: mock store (optional) + Playwright store adapter + simulated
// SMS + agent behind a Twilio-shaped webhook. Ports stay in 18500-18599.

import { startMockStore } from "./store/server.js";
import { storeFromEnv } from "./store/adapter.js";
import { SimulatedSms, startSmsWebhook } from "./sms/transport.js";
import { TextToBuyAgent } from "./agent/agent.js";

export const STORE_PORT = Number(process.env.STORE_PORT ?? 18510);
export const SMS_PORT = Number(process.env.SMS_PORT ?? 18511);

export async function startStack() {
  const mock = (process.env.STORE_KIND ?? "mock") === "mock" ? await startMockStore(STORE_PORT) : null;
  const store = storeFromEnv(mock?.url ?? `http://127.0.0.1:${STORE_PORT}`);
  const sms = new SimulatedSms();
  const agent = await TextToBuyAgent.create(store, sms);
  const webhook = await startSmsWebhook(SMS_PORT, (from, body) => agent.onInbound(from, body));
  return {
    mock, store, sms, agent, webhook,
    async close() { await webhook.close(); await store.close(); await mock?.close(); },
  };
}
