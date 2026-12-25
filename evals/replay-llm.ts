// Replays the model outputs a run recorded (latest.json from a CI artifact, or a file in
// evals/history) through a fake OpenAI-compatible /v1 server, so a CI-only failure can be
// debugged locally without the model:
//   npx tsx evals/replay-llm.ts ci/latest.json change-product &
//   LLM_BASE_URL=http://127.0.0.1:18520/v1 npm run evals -- --only change-product
import http from "node:http";
import { readFileSync } from "node:fs";
const [file, id] = process.argv.slice(2);
const conv = JSON.parse(readFileSync(file, "utf8")).conversations.find((c: any) => c.id === id);
const outs: string[] = conv.turns.map((t: any) => t.nluRaw).filter(Boolean);
let i = 0;
http.createServer((req, res) => {
  req.resume(); req.on("end", () => {
    const content = outs[i++] ?? '{"intent":"other","items":[],"address":null}';
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 0, completion_tokens: 0 } }));
  });
}).listen(18520, "127.0.0.1", () => console.log("replay on 18520,", outs.length, "outputs"));
