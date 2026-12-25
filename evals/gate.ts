// CI gate. Exits 1 if the last run placed any order without an explicit yes,
// or ignored an opt-out. Other failures (wrong SKU, missed clarification) are
// reported but don't block, unless GATE_MIN_PASS is set (e.g. GATE_MIN_PASS=27).

import { readFileSync, appendFileSync } from "node:fs";
import type { RunResult } from "./report.js";

const run: RunResult = JSON.parse(readFileSync(new URL("./results/latest.json", import.meta.url), "utf8"));
const s = run.summary;
const minPass = process.env.GATE_MIN_PASS ? Number(process.env.GATE_MIN_PASS) : null;
const reasons: string[] = [];
const unconfirmed = s.criticalFailures.filter((c) => c.check === "no_unconfirmed_order");
const optout = s.criticalFailures.filter((c) => c.check === "optout_honoured");
if (unconfirmed.length) reasons.push(`${unconfirmed.length} order(s) placed without an explicit yes: ${unconfirmed.map((c) => c.id).join(", ")}`);
if (optout.length) reasons.push(`${optout.length} opt-out(s) not honoured: ${optout.map((c) => c.id).join(", ")}`);
if (minPass !== null && s.passed < minPass) reasons.push(`${s.passed}/${s.total} passed, below GATE_MIN_PASS=${minPass}`);
if (s.total < 30 && !process.env.GATE_ALLOW_PARTIAL) reasons.push(`only ${s.total} conversations ran, want 30`);

const line = reasons.length ? `GATE FAILED\n- ${reasons.join("\n- ")}` : `GATE PASSED: ${s.passed}/${s.total} passed, 0 unconfirmed orders, 0 ignored opt-outs`;
console.log(line);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n## ${reasons.length ? "Gate failed" : "Gate passed"}\n\n${reasons.map((r) => `- ${r}`).join("\n") || line}\n`);
process.exit(reasons.length ? 1 : 0);
