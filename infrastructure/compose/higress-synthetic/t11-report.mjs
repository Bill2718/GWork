#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fields = new Set([
  "schemaVersion", "evidenceClass", "runId", "taskSetId", "taskSetSha256", "taskId",
  "modelId", "providerId", "providerModelVersion", "attempt", "startedAt", "latencyMs",
  "timeToFirstByteMs", "success", "protocolError", "errorCategory", "inputTokens",
  "outputTokens", "usageSource", "costUsd", "pricingVersion",
]);
const hashPattern = /^[a-f0-9]{64}$/iu;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/u;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function isId(value) {
  return typeof value === "string" && idPattern.test(value);
}

function validateRecord(record, index) {
  const prefix = `record ${index + 1}`;
  assert(record && typeof record === "object" && !Array.isArray(record), `${prefix}: expected an object`);
  for (const key of Object.keys(record)) assert(fields.has(key), `${prefix}: unknown field ${key}`);
  for (const key of fields) assert(Object.hasOwn(record, key), `${prefix}: missing field ${key}`);
  assert(record.schemaVersion === 1, `${prefix}: unsupported schemaVersion`);
  assert(["real", "synthetic"].includes(record.evidenceClass), `${prefix}: invalid evidenceClass`);
  for (const key of ["runId", "taskSetId", "taskId", "modelId", "providerId", "providerModelVersion"])
    assert(isId(record[key]), `${prefix}: invalid ${key}`);
  assert(typeof record.taskSetSha256 === "string" && hashPattern.test(record.taskSetSha256), `${prefix}: invalid taskSetSha256`);
  assert(Number.isSafeInteger(record.attempt) && record.attempt > 0, `${prefix}: attempt must be a positive integer`);
  assert(typeof record.startedAt === "string" && Number.isFinite(Date.parse(record.startedAt)), `${prefix}: invalid startedAt`);
  for (const key of ["latencyMs", "timeToFirstByteMs"])
    assert(typeof record[key] === "number" && Number.isFinite(record[key]) && record[key] >= 0, `${prefix}: invalid ${key}`);
  assert(record.timeToFirstByteMs <= record.latencyMs, `${prefix}: timeToFirstByteMs exceeds latencyMs`);
  assert(typeof record.success === "boolean", `${prefix}: success must be boolean`);
  assert(typeof record.protocolError === "boolean", `${prefix}: protocolError must be boolean`);
  assert(record.errorCategory === null || isId(record.errorCategory), `${prefix}: invalid errorCategory`);
  for (const key of ["inputTokens", "outputTokens"])
    assert(record[key] === null || (Number.isSafeInteger(record[key]) && record[key] >= 0), `${prefix}: invalid ${key}`);
  assert(["real_provider", "synthetic_fixture", "unavailable"].includes(record.usageSource), `${prefix}: invalid usageSource`);
  if (record.usageSource === "unavailable")
    assert(record.inputTokens === null && record.outputTokens === null, `${prefix}: unavailable usage must have null token counts`);
  if (record.usageSource === "real_provider")
    assert(record.evidenceClass === "real" && (record.inputTokens !== null || record.outputTokens !== null), `${prefix}: real provider usage requires real evidence and a token count`);
  if (record.usageSource === "synthetic_fixture")
    assert(record.evidenceClass === "synthetic", `${prefix}: fixture usage cannot be labeled as real evidence`);
  if (record.evidenceClass === "synthetic")
    assert(record.usageSource === "synthetic_fixture", `${prefix}: synthetic evidence must label fixture usage`);
  assert(record.costUsd === null || (typeof record.costUsd === "number" && Number.isFinite(record.costUsd) && record.costUsd >= 0), `${prefix}: invalid costUsd`);
  assert(record.pricingVersion === null || isId(record.pricingVersion), `${prefix}: invalid pricingVersion`);
  if (record.costUsd === null) assert(record.pricingVersion === null, `${prefix}: missing cost must not cite a pricing version`);
  else assert(record.evidenceClass === "real" && record.pricingVersion !== null, `${prefix}: priced cost requires real evidence and a pricing version`);
  if (record.evidenceClass === "synthetic") assert(record.costUsd === null, `${prefix}: synthetic cost must always be null`);
}

function validateRecords(records) {
  assert(Array.isArray(records) && records.length > 0, "input contains no records");
  records.forEach(validateRecord);
  const seen = new Set();
  for (const record of records) {
    const key = [record.runId, record.providerId, record.modelId, record.taskSetSha256, record.taskId, record.attempt].join("\u0000");
    assert(!seen.has(key), `duplicate attempt for ${record.providerId}/${record.modelId}/${record.taskId} (${record.runId}, attempt ${record.attempt})`);
    seen.add(key);
  }
  return records;
}

export function parseJsonl(text) {
  const records = [];
  for (const [lineIndex, line] of text.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      throw new Error(`line ${lineIndex + 1}: invalid JSON`);
    }
  }
  return validateRecords(records);
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function nullableSum(records, key) {
  if (records.some((record) => record[key] === null)) return null;
  return records.reduce((sum, record) => sum + record[key], 0);
}

function coverage(records) {
  return records.map(({ taskId, attempt }) => `${taskId}\u0000${attempt}`).sort().join("\u0001");
}

export function summarize(records) {
  records = validateRecords(records);
  const real = records.filter(({ evidenceClass }) => evidenceClass === "real");
  const syntheticCount = records.length - real.length;
  const groups = new Map();
  for (const record of records) {
    const key = [record.evidenceClass, record.providerId, record.modelId, record.providerModelVersion, record.taskSetId, record.taskSetSha256].join("\u0000");
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }

  const summaries = [...groups.values()].map((items) => {
    const first = items[0];
    const attempts = first.evidenceClass === "real" ? items : [];
    const succeeded = attempts.filter(({ success }) => success).length;
    const taskSetModels = real.filter((record) => record.taskSetSha256 === first.taskSetSha256);
    const distinctModels = new Set(taskSetModels.map(({ providerId, modelId }) => `${providerId}/${modelId}`));
    const compatibleCoverage = taskSetModels.length > 0 && taskSetModels.every((record) => coverage(
      taskSetModels.filter((candidate) => candidate.providerId === record.providerId && candidate.modelId === record.modelId),
    ) === coverage(taskSetModels.filter((candidate) => candidate.providerId === taskSetModels[0].providerId && candidate.modelId === taskSetModels[0].modelId)));
    const sameTaskSetIdentity = taskSetModels.every(({ taskSetId }) => taskSetId === first.taskSetId);
    const gateReasons = [];
    if (first.evidenceClass !== "real") gateReasons.push("synthetic evidence is excluded from T11");
    if (first.evidenceClass === "real" && distinctModels.size < 3) gateReasons.push("fewer than three real provider/model pairs share this task set");
    if (first.evidenceClass === "real" && !sameTaskSetIdentity) gateReasons.push("taskSetId differs across model results");
    if (first.evidenceClass === "real" && !compatibleCoverage) gateReasons.push("models do not have identical task and attempt coverage");
    if (attempts.some(({ protocolError }) => protocolError)) gateReasons.push("one or more protocol errors occurred");
    if (attempts.some(({ costUsd }) => costUsd === null)) gateReasons.push("one or more costs are unavailable");
    return {
      evidenceClass: first.evidenceClass,
      providerId: first.providerId,
      modelId: first.modelId,
      providerModelVersion: first.providerModelVersion,
      taskSetId: first.taskSetId,
      taskSetSha256: first.taskSetSha256,
      attempts: attempts.length,
      succeeded,
      successRate: attempts.length ? succeeded / attempts.length : null,
      p50LatencyMs: percentile(attempts.map(({ latencyMs }) => latencyMs), 0.5),
      p95LatencyMs: percentile(attempts.map(({ latencyMs }) => latencyMs), 0.95),
      protocolBlocked: attempts.filter(({ protocolError }) => protocolError).length,
      inputTokensTotal: attempts.length ? nullableSum(attempts, "inputTokens") : null,
      outputTokensTotal: attempts.length ? nullableSum(attempts, "outputTokens") : null,
      costUsdTotal: attempts.length ? nullableSum(attempts, "costUsd") : null,
      gateEligible: first.evidenceClass === "real" && gateReasons.length === 0,
      gateReasons,
    };
  }).sort((a, b) => `${a.evidenceClass}/${a.providerId}/${a.modelId}`.localeCompare(`${b.evidenceClass}/${b.providerId}/${b.modelId}`));

  const realSummaries = summaries.filter(({ evidenceClass }) => evidenceClass === "real");
  const reportReasons = [];
  if (realSummaries.length < 3) reportReasons.push("fewer than three real model groups");
  const eligibleTaskSet = realSummaries.find(({ gateEligible }) => gateEligible)?.taskSetSha256;
  if (!eligibleTaskSet) reportReasons.push("no complete, comparable real-model task set");
  return {
    schemaVersion: 1,
    reportType: "gwork.t11-benchmark-summary",
    sourceRecords: records.length,
    syntheticExcluded: syntheticCount,
    t11Decision: "not_assessed",
    t11Passed: false,
    gateEligible: Boolean(eligibleTaskSet && realSummaries.filter(({ gateEligible, taskSetSha256 }) => gateEligible && taskSetSha256 === eligibleTaskSet).length >= 3),
    gateReasons: reportReasons,
    method: {
      successRate: "success count / all real attempts; failed attempts remain in denominator",
      percentiles: "linear interpolation over sorted latencyMs values",
      unavailable: "missing usage totals and cost totals are null, never zero",
      synthetic: "synthetic records are reported separately and never contribute to T11 metrics or eligibility",
      gateEligible: "measurement completeness only; not a T11 pass or independent verification that evidence is genuinely from providers",
    },
    byModel: summaries,
  };
}

async function main() {
  const [, , inputPath, outputPath] = process.argv;
  if (!inputPath || process.argv.length > 4) throw new Error("usage: node t11-report.mjs <input.jsonl> [output.json]");
  const records = parseJsonl(await readFile(inputPath, "utf8"));
  const output = `${JSON.stringify(summarize(records), null, 2)}\n`;
  if (outputPath) await writeFile(outputPath, output, { flag: "wx", mode: 0o600 });
  else process.stdout.write(output);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
