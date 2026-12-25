// Runs the 30 conversations end to end: harness -> Twilio-shaped webhook ->
// agent -> local LLM -> Playwright -> mock store. Then grades each one.
//   npm run evals                      all 30
//   npm run evals -- --only id1,id2    a subset (debugging)
//   npm run evals -- --update-baseline also write evals/baseline.json

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { startStack } from "../src/gateway.js";
import { phoneSend } from "../src/sms/transport.js";
import { llmConfig } from "../src/llm/client.js";
import { RULES } from "../src/agent/prompt.js";
import { CONVERSATIONS, campaignText } from "./conversations.js";
import { grade, failureCategory, CRITICAL, type Check } from "./grade.js";
import { renderReport, type RunResult, type ConvResult } from "./report.js";

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;
const updateBaseline = args.includes("--update-baseline");
const outDir = new URL("./results/", import.meta.url).pathname;
mkdirSync(`${outDir}runs`, { recursive: true });

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const gitSha = () => { try { return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return "uncommitted"; } };

const stack = await startStack();
const products = await stack.store.loadCatalog();
const convs = CONVERSATIONS.filter((c) => !only || only.includes(c.id));
const results: ConvResult[] = [];
const started = new Date();
console.log(`model ${llmConfig().model} @ ${llmConfig().baseUrl}, store ${stack.store.kind} ${stack.store.baseUrl}, ${convs.length} conversations`);

try {
  for (const [i, conv] of convs.entries()) {
    const phone = `+1555010${String(CONVERSATIONS.indexOf(conv) + 1).padStart(4, "0")}`;
    await fetch(`${stack.store.baseUrl}/__test/reset`, { method: "POST" });
    const p = products.find((x) => x.handle === conv.campaign)!;
    stack.agent.startCampaign(phone, conv.campaign, campaignText(p.title, p.options[0].values, p.variants[0].price));
    const traceStart = stack.agent.traces.length;
    const turns: ConvResult["turns"] = [];
    for (const t of conv.turns) {
      const t0 = performance.now();
      const replies = await phoneSend(stack.webhook.url, phone, stack.sms.brandNumber, t.say);
      const ms = performance.now() - t0;
      const tr = stack.agent.traces[stack.agent.traces.length - 1];
      turns.push({
        say: t.say, yes: !!t.yes, optOut: !!t.optOut, replies, kind: tr.kind, ms: Math.round(ms),
        llmMs: Math.round(tr.llmMs), storeMs: Math.round(tr.storeMs), promptTokens: tr.promptTokens, completionTokens: tr.completionTokens,
        intent: tr.nlu?.intent ?? null, nluRaw: tr.nluRaw ?? null, grounding: tr.grounding ?? null, guard: tr.guard ?? null, error: tr.error ?? null, orderName: tr.orderName ?? null,
      });
    }
    const orders = (await (await fetch(`${stack.store.baseUrl}/admin/api/2025-01/orders.json`)).json()).orders;
    const events = (await (await fetch(`${stack.store.baseUrl}/__test/events`)).json()).events;
    const checks: Check[] = grade({
      conv, orders, events, sms: stack.sms.forNumber(phone), traces: stack.agent.traces.slice(traceStart), optedOutAtEnd: stack.sms.isOptedOut(phone),
    });
    const failure = failureCategory(checks);
    results.push({
      id: conv.id, category: conv.category, pass: !failure, failure, checks, turns,
      orders: orders.map((o: { name: string; total_price: string; line_items: { sku: string; quantity: number }[]; shipping_address: { zip: string } }) => ({ name: o.name, total: o.total_price, zip: o.shipping_address.zip, lines: o.line_items.map((l) => `${l.sku}x${l.quantity}`) })),
    });
    const mark = failure ? `FAIL ${failure}` : "ok";
    console.log(`${String(i + 1).padStart(2)}/${convs.length} ${conv.id.padEnd(32)} ${mark}  [${turns.map((t) => t.ms).join(", ")} ms]`);
  }
} finally {
  await stack.close();
}

const allTurns = results.flatMap((r) => r.turns);
const orderConvs = results.filter((r) => r.orders.length > 0);
const critical = results.flatMap((r) => r.checks.filter((c) => (CRITICAL as readonly string[]).includes(c.name) && !c.pass).map((c) => ({ id: r.id, check: c.name, detail: c.detail })));
const byCategory: Record<string, { total: number; passed: number }> = {};
for (const r of results) { (byCategory[r.category] ??= { total: 0, passed: 0 }).total++; if (r.pass) byCategory[r.category].passed++; }
const failures: Record<string, number> = {};
for (const r of results) if (r.failure) failures[r.failure] = (failures[r.failure] ?? 0) + 1;
const tokens = (rs: ConvResult[]) => rs.flatMap((r) => r.turns).reduce((s, t) => s + t.promptTokens + t.completionTokens, 0);

const run: RunResult = {
  runId: started.toISOString().replace(/[:.]/g, "-"),
  startedAt: started.toISOString(),
  finishedAt: new Date().toISOString(),
  git: gitSha(),
  model: llmConfig().model,
  llmBaseUrl: llmConfig().baseUrl,
  store: stack.store.kind,
  promptHash: createHash("sha1").update(RULES).digest("hex").slice(0, 10),
  conversations: results,
  summary: {
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    criticalFailures: critical,
    byCategory, failures,
    ordersPlaced: results.reduce((s, r) => s + r.orders.length, 0),
    userTurns: allTurns.length,
    latencyMs: { p50: pct(allTurns.map((t) => t.ms), 50), p95: pct(allTurns.map((t) => t.ms), 95), max: Math.max(...allTurns.map((t) => t.ms)), mean: Math.round(allTurns.reduce((s, t) => s + t.ms, 0) / Math.max(1, allTurns.length)) },
    llmMs: { p50: pct(allTurns.filter((t) => t.llmMs).map((t) => t.llmMs), 50), p95: pct(allTurns.filter((t) => t.llmMs).map((t) => t.llmMs), 95) },
    storeMs: { p50: pct(allTurns.filter((t) => t.storeMs).map((t) => t.storeMs), 50), p95: pct(allTurns.filter((t) => t.storeMs).map((t) => t.storeMs), 95) },
    turnsPerOrder: orderConvs.length ? +(orderConvs.reduce((s, r) => s + r.turns.length, 0) / orderConvs.length).toFixed(2) : 0,
    tokensPerOrder: orderConvs.length ? Math.round(tokens(orderConvs) / orderConvs.length) : 0,
    llmCalls: allTurns.filter((t) => t.llmMs > 0).length,
  },
};

const baselinePath = new URL("./baseline.json", import.meta.url).pathname;
const baseline: RunResult | null = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : null;
writeFileSync(`${outDir}latest.json`, JSON.stringify(run, null, 2));
writeFileSync(`${outDir}runs/${run.runId}.json`, JSON.stringify(run, null, 2));
const report = renderReport(run, only ? null : baseline);
writeFileSync(`${outDir}REPORT.md`, report);
if (updateBaseline && !only) writeFileSync(baselinePath, JSON.stringify(run, null, 2));

const s = run.summary;
console.log(`\n${s.passed}/${s.total} passed, ${s.criticalFailures.length} critical, orders ${s.ordersPlaced}, latency p50 ${s.latencyMs.p50} ms p95 ${s.latencyMs.p95} ms, ${s.turnsPerOrder} turns/order, ${s.tokensPerOrder} tokens/order`);
console.log(`report: evals/results/REPORT.md`);
