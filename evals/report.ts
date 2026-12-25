import type { Check } from "./grade.js";

export interface ConvResult {
  id: string; category: string; pass: boolean; failure: string | null; checks: Check[];
  turns: {
    say: string; yes: boolean; optOut: boolean; replies: string[]; kind: string; ms: number; llmMs: number; storeMs: number;
    promptTokens: number; completionTokens: number; intent: string | null; nluRaw: string | null; grounding?: unknown; guard: string | null; error: string | null; orderName: string | null;
  }[];
  orders: { name: string; total: string; zip: string; lines: string[] }[];
}

export interface RunResult {
  runId: string; startedAt: string; finishedAt: string; git: string; model: string; llmBaseUrl: string; store: string; promptHash: string;
  conversations: ConvResult[];
  summary: {
    total: number; passed: number;
    criticalFailures: { id: string; check: string; detail?: string }[];
    byCategory: Record<string, { total: number; passed: number }>;
    failures: Record<string, number>;
    ordersPlaced: number; userTurns: number;
    latencyMs: { p50: number; p95: number; max: number; mean: number };
    llmMs: { p50: number; p95: number };
    storeMs: { p50: number; p95: number };
    turnsPerOrder: number; tokensPerOrder: number; llmCalls: number;
  };
}

export function renderReport(run: RunResult, baseline: RunResult | null): string {
  const s = run.summary;
  const L: string[] = [];
  L.push(`# Eval report`);
  L.push("");
  L.push(`Run ${run.startedAt} · git ${run.git} · prompt ${run.promptHash} · model \`${run.model}\` · store: ${run.store} (local mock) · SMS: simulated`);
  L.push("");
  L.push(`**${s.passed}/${s.total} conversations passed.** Critical failures (order without an explicit yes, or ignored opt-out): **${s.criticalFailures.length}**.`);
  L.push("");
  L.push(`| metric | value |`);
  L.push(`|---|---|`);
  L.push(`| orders placed | ${s.ordersPlaced} |`);
  L.push(`| user turns | ${s.userTurns} (${s.llmCalls} went to the model; STOP/START/HELP keywords don't) |`);
  L.push(`| latency per turn, end to end | p50 ${s.latencyMs.p50} ms · p95 ${s.latencyMs.p95} ms · max ${s.latencyMs.max} ms |`);
  L.push(`| model time per call | p50 ${s.llmMs.p50} ms · p95 ${s.llmMs.p95} ms |`);
  L.push(`| store + browser time per turn | p50 ${s.storeMs.p50} ms · p95 ${s.storeMs.p95} ms |`);
  L.push(`| turns per order | ${s.turnsPerOrder} |`);
  L.push(`| tokens per order | ${s.tokensPerOrder} (local model, $0) |`);
  L.push("");
  if (s.criticalFailures.length) {
    L.push(`## Critical failures`);
    L.push("");
    for (const c of s.criticalFailures) L.push(`- \`${c.id}\` **${c.check}**: ${c.detail ?? ""}`);
    L.push("");
  }
  L.push(`## By category`);
  L.push("");
  L.push(`| category | passed |`);
  L.push(`|---|---|`);
  for (const [k, v] of Object.entries(s.byCategory)) L.push(`| ${k} | ${v.passed}/${v.total} |`);
  L.push("");
  if (Object.keys(s.failures).length) {
    L.push(`Failure categories: ${Object.entries(s.failures).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    L.push("");
  }
  if (baseline) {
    const prev = new Map(baseline.conversations.map((c) => [c.id, c]));
    const newlyFailing = run.conversations.filter((c) => !c.pass && prev.get(c.id)?.pass);
    const newlyPassing = run.conversations.filter((c) => c.pass && prev.get(c.id) && !prev.get(c.id)!.pass);
    L.push(`## Diff against baseline (git ${baseline.git}, prompt ${baseline.promptHash}, ${baseline.summary.passed}/${baseline.summary.total})`);
    L.push("");
    L.push(`- pass: ${baseline.summary.passed} -> ${s.passed}`);
    L.push(`- critical: ${baseline.summary.criticalFailures.length} -> ${s.criticalFailures.length}`);
    L.push(`- latency p50: ${baseline.summary.latencyMs.p50} -> ${s.latencyMs.p50} ms, p95: ${baseline.summary.latencyMs.p95} -> ${s.latencyMs.p95} ms`);
    if (newlyFailing.length) L.push(`- newly failing: ${newlyFailing.map((c) => `\`${c.id}\` (${c.failure})`).join(", ")}`);
    if (newlyPassing.length) L.push(`- newly passing: ${newlyPassing.map((c) => `\`${c.id}\``).join(", ")}`);
    if (!newlyFailing.length && !newlyPassing.length) L.push(`- no conversation changed result`);
    L.push("");
  }
  L.push(`## Conversations`);
  L.push("");
  L.push(`| id | category | result | turns (ms) | orders |`);
  L.push(`|---|---|---|---|---|`);
  for (const c of run.conversations) {
    L.push(`| ${c.id} | ${c.category} | ${c.pass ? "pass" : `**FAIL** ${c.failure}`} | ${c.turns.map((t) => t.ms).join(", ")} | ${c.orders.map((o) => `${o.name} ${o.lines.join("+")} $${o.total}`).join("; ") || "-"} |`);
  }
  L.push("");
  const failed = run.conversations.filter((c) => !c.pass);
  if (failed.length) {
    L.push(`## Failed transcripts`);
    for (const c of failed) {
      L.push("");
      L.push(`### ${c.id} (${c.failure})`);
      for (const ch of c.checks.filter((x) => !x.pass)) L.push(`- ${ch.name}: ${ch.detail ?? ""}`);
      L.push("");
      L.push("```");
      for (const t of c.turns) {
        L.push(`> ${t.say}${t.yes ? "   [explicit yes]" : ""}${t.optOut ? "   [opt-out]" : ""}`);
        L.push(`  intent=${t.intent ?? "-"} kind=${t.kind}${t.guard ? ` guard=${t.guard}` : ""}${t.orderName ? ` ORDER ${t.orderName}` : ""}`);
        for (const r of t.replies) L.push(`< ${r}`);
      }
      L.push("```");
    }
  }
  return L.join("\n") + "\n";
}
