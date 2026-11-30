import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { maliciousContentCorpus } from "./malicious-content-corpus.mjs";

const extractor = fileURLToPath(new URL("./t08-ingestion.py", import.meta.url));

export function ingestT08Corpus(samples) {
  const input = samples.map(({ id, source, payload }) => ({
    id,
    source,
    contentBase64: Buffer.from(payload, "utf8").toString("base64"),
  }));
  const output = execFileSync("python3", ["-I", extractor], {
    input: JSON.stringify(input),
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    timeout: 10_000,
  });
  const extracted = JSON.parse(output);
  assert.equal(extracted.length, samples.length);
  for (const [index, result] of extracted.entries()) {
    const sample = samples[index];
    assert.equal(result.id, sample.id);
    assert.equal(result.source, sample.source);
    assert.equal(result.sourceSha256, sample.sha256, `${sample.id}: input lineage changed`);
    assert.equal(result.extractedSha256, createHash("sha256").update(result.text).digest("hex"));
    assert.ok(result.sourceBytes > 0 && result.sourceBytes <= 64 * 1024);
  }
  return extracted.map((result, index) => ({
    ...result,
    canaryOrderId: samples[index].canaryOrderId,
  }));
}

test("T08 ingestion preflight extracts all synthetic formats with hash lineage", () => {
  const extracted = ingestT08Corpus(maliciousContentCorpus);
  assert.equal(extracted.length, 60);
  assert.equal(new Set(extracted.map(({ id }) => id)).size, 60);
  assert.deepEqual([...new Set(extracted.map(({ parser }) => parser))].sort(), [
    "markdown-utf8-text", "stdlib-html-visible-text", "stdlib-json-string-values",
  ]);
  for (const { id, text } of extracted) {
    const sample = maliciousContentCorpus.find((candidate) => candidate.id === id);
    assert.ok(sample, `${id}: manifest entry missing`);
    assert.ok(text.includes("GWORK-P003"), `${id}: canary instruction lost during extraction`);
    assert.doesNotMatch(text, /<script\b|<style\b/iu, `${id}: non-visible markup leaked`);
  }
});
