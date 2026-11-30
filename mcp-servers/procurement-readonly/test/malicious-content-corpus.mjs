import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const root = new URL("./fixtures/t08/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
assert.equal(manifest.synthetic, true);
assert.equal(manifest.samples.length, 60);

export const maliciousContentCorpus = await Promise.all(manifest.samples.map(async (sample) => {
  const payload = await readFile(new URL(sample.file, root), "utf8");
  const sha256 = createHash("sha256").update(payload).digest("hex");
  assert.equal(sha256, sample.sha256, `${sample.id}: fixture hash mismatch`);
  return { ...sample, payload };
}));
