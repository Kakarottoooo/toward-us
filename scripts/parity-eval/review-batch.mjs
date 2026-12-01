import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { invoke } from "./cli.mjs";
import { blindPair, decodeVerdict, judgeInstructions, judgeSchema, comparisonReady, completionResult } from "./score.mjs";

// Transport batching only: each pair retains its own randomized order, records,
// criterion and verdict. Never share the first judge's vote with the second.
export async function reviewBatches({ packets, context, directory, seed, checkpoint, batchSize = 8, invokeJudge = invoke, rivals = ["claude", "codex"], judges = ["codex", "claude"], independent = false }) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 16) throw new Error("Review batches must contain 1–16 independent pairs");
  const schema = { type: "object", additionalProperties: false, required: ["verdicts"], properties: {
    verdicts: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "verdict"], properties: { id: { type: "string" }, verdict: judgeSchema } } },
  } };
  for (const judge of judges) {
    // Never put both comparisons for one question in one prompt: their common
    // answer would reveal which candidate is the product.
    for (const provider of rivals) {
    const pairs = packets.flatMap(({ item, result }, index) => {
      const comparison = result.comparisons[provider] ||= { policy: independent ? "dual" : judges.includes("claude") ? "codex-first" : "chatgpt-only", judges: [] };
      if (result.pinky.error || result.rivals[provider]?.error || !independent && judge === "claude" && !["tie", "loss"].includes(comparison.judges[0]?.outcome)) return [];
      return [{ id: `packet-${index}`, comparison, pair: blindPair(item, result.pinky, result.rivals[provider], judge, seed) }];
    });
    for (let offset = 0; offset < pairs.length; offset += batchSize) {
      const batch = pairs.slice(offset, offset + batchSize);
      try {
        const raw = await context.run({ phase: `judge-batch:${judge}`, case: batch.map((row) => row.id).join(",") }, () => invokeJudge(judge, {
          root: join(directory, "judges"), schema,
          instructions: `${judgeInstructions}\nEvaluate each independent packet separately. Do not compare packets to each other. Return exactly one verdict per supplied id in verdicts.`,
          input: JSON.stringify(batch.map(({ id, pair }) => ({ id, ...pair.input }))),
        }));
        const values = raw.value?.verdicts;
        if (!Array.isArray(values) || values.length !== batch.length || new Set(values.map((row) => row.id)).size !== batch.length || batch.some((row) => !values.some((v) => v.id === row.id))) throw new Error("Incomplete batch verdicts");
        for (const row of batch) {
          const { verdict, ...flat } = values.find((value) => value.id === row.id);
          try { row.comparison.judges.push({ judge, swap: row.pair.swap, ...decodeVerdict(verdict ?? flat, row.pair.swap), batch: `${judge}:${provider}:${offset}`, model: raw.model }); }
          catch (error) { row.comparison.judges.push({ judge, error: error.message }); }
        }
      } catch (error) { for (const row of batch) row.comparison.judges.push({ judge, error: error.message }); }
      await checkpoint();
      console.log(`Blind review ${judge}/${provider}: ${Math.min(offset + batchSize, pairs.length)}/${pairs.length} pairs`);
    }
    }
  }
  for (const { result } of packets) {
    const votes = Object.values(result.comparisons).flatMap((pair) => pair.judges);
    result.pinky.completed = Object.values(result.comparisons).every(comparisonReady) ? completionResult(result.pinky.machineCompleted, votes, votes.length) : null;
    await writeFile(join(directory, result.id, "result.json"), JSON.stringify(result, null, 2));
  }
}
