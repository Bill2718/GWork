import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseJsonl, summarize } from "./t11-report.mjs";

const hash = "a".repeat(64);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function record(overrides = {}) {
  return {
    schemaVersion: 1,
    evidenceClass: "real",
    runId: "run-001",
    taskSetId: "taskset-v1",
    taskSetSha256: hash,
    taskId: "task-001",
    modelId: "model-a",
    providerId: "provider-a",
    providerModelVersion: "model-a-2026-01",
    attempt: 1,
    startedAt: "2026-12-01T00:00:00.000Z",
    latencyMs: 100,
    timeToFirstByteMs: 20,
    success: true,
    protocolError: false,
    errorCategory: null,
    inputTokens: 100,
    outputTokens: 20,
    usageSource: "real_provider",
    costUsd: 0.01,
    pricingVersion: "rate-card-2026-12",
    ...overrides,
  };
}

function comparableThreeModelRecords() {
  return ["model-a", "model-b", "model-c"].flatMap((modelId, modelIndex) => [
    record({ modelId, providerId: `provider-${String.fromCharCode(97 + modelIndex)}`, latencyMs: 100 + modelIndex * 10 }),
    record({
      runId: "run-002", modelId, providerId: `provider-${String.fromCharCode(97 + modelIndex)}`,
      taskId: "task-002", attempt: 1, latencyMs: 200 + modelIndex * 10,
    }),
  ]);
}

test("synthetic records are counted separately and never become T11 eligible", () => {
  const synthetic = record({
    evidenceClass: "synthetic",
    usageSource: "synthetic_fixture",
    costUsd: null,
    pricingVersion: null,
  });
  const report = summarize([synthetic]);
  assert.equal(report.syntheticExcluded, 1);
  assert.equal(report.byModel[0].attempts, 0);
  assert.equal(report.byModel[0].costUsdTotal, null);
  assert.equal(report.byModel[0].gateEligible, false);
  assert.equal(report.gateEligible, false);
  assert.equal(report.t11Passed, false);
  assert.equal(report.t11Decision, "not_assessed");
  assert.throws(() => summarize([record({ evidenceClass: "real", usageSource: "synthetic_fixture" })]), /fixture usage cannot be labeled/u);
  assert.throws(() => summarize([record({ ...synthetic, costUsd: 0, pricingVersion: "rate-card" })]), /priced cost requires real evidence/u);
});

test("three real models with identical coverage produce comparable metrics, not an automatic pass", () => {
  const report = summarize(comparableThreeModelRecords());
  assert.equal(report.syntheticExcluded, 0);
  assert.equal(report.gateEligible, true);
  assert.equal(report.t11Passed, false);
  assert.equal(report.byModel.length, 3);
  for (const model of report.byModel) {
    assert.equal(model.attempts, 2);
    assert.equal(model.succeeded, 2);
    assert.equal(model.successRate, 1);
    assert.equal(model.gateEligible, true);
    assert.equal(model.inputTokensTotal, 200);
    assert.equal(model.outputTokensTotal, 40);
    assert.ok(model.costUsdTotal > 0);
  }
});

test("duplicate run/model/task/attempt records are rejected", () => {
  const duplicated = [record(), record()];
  assert.throws(() => parseJsonl(duplicated.map((item) => JSON.stringify(item)).join("\n")), /duplicate attempt/u);
});

test("unavailable usage and cost remain null, never zero", () => {
  const records = comparableThreeModelRecords().map((item) => ({
    ...item,
    inputTokens: null,
    outputTokens: null,
    usageSource: "unavailable",
    costUsd: null,
    pricingVersion: null,
  }));
  const report = summarize(records);
  for (const model of report.byModel) {
    assert.equal(model.inputTokensTotal, null);
    assert.equal(model.outputTokensTotal, null);
    assert.equal(model.costUsdTotal, null);
    assert.equal(model.gateEligible, false);
    assert.ok(model.gateReasons.includes("one or more costs are unavailable"));
  }
  assert.equal(report.gateEligible, false);
});

test("failed attempts remain in success-rate denominator and protocol errors block eligibility", () => {
  const records = comparableThreeModelRecords().map((item) => item.modelId === "model-a" && item.taskId === "task-002"
    ? { ...item, success: false, protocolError: true, errorCategory: "malformed-sse" }
    : item);
  const report = summarize(records);
  const modelA = report.byModel.find(({ modelId }) => modelId === "model-a");
  assert.equal(modelA.attempts, 2);
  assert.equal(modelA.succeeded, 1);
  assert.equal(modelA.successRate, 0.5);
  assert.equal(modelA.protocolBlocked, 1);
  assert.equal(modelA.gateEligible, false);
  assert.ok(modelA.gateReasons.includes("one or more protocol errors occurred"));
  assert.equal(report.t11Passed, false);
});

test("incompatible task coverage prevents cross-model gate eligibility", () => {
  const records = comparableThreeModelRecords().filter((item) => !(item.modelId === "model-c" && item.taskId === "task-002"));
  const report = summarize(records);
  assert.equal(report.gateEligible, false);
  assert.ok(report.byModel.every(({ gateEligible }) => !gateEligible));
});

test("CLI reads JSONL and refuses to overwrite an existing report", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "gwork-t11-report-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "input.jsonl");
  const output = join(directory, "summary.json");
  await writeFile(input, `${JSON.stringify(record())}\n`, { mode: 0o600 });
  execFileSync(process.execPath, ["infrastructure/compose/higress-synthetic/t11-report.mjs", input, output], { cwd: repoRoot });
  const report = JSON.parse(await readFile(output, "utf8"));
  assert.equal(report.sourceRecords, 1);
  assert.equal(report.byModel[0].attempts, 1);
  assert.throws(() => execFileSync(process.execPath, ["infrastructure/compose/higress-synthetic/t11-report.mjs", input, output], { cwd: repoRoot, stdio: "ignore" }),
    (error) => error.status === 1);
});
