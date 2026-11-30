import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const image = process.argv[2] ?? "gwork-dsh-smoke:0.2.2-rc.5";
const docker = async (...args) => (await exec("docker", args, { timeout: 12_000 })).stdout.trim();

async function status(name) {
  return JSON.parse(await docker("inspect", "--format", "{{json .State}}", name));
}

async function waitForOutput(name, message) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const logs = await docker("logs", name);
    if (logs.split("\n").includes(message)) return;
    if (!(await status(name)).Running) throw new Error(`${name} exited before ${message}: ${logs}`);
    await delay(100);
  }
  throw new Error(`Timeout waiting for ${message}: ${await docker("logs", name)}`);
}

async function startContainer(name, id) {
  await docker(
    "run", "--detach", "--init", "--name", name, "--pull=never",
    "--network", "none", "--read-only", "--user", "1000:1000",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,mode=1777,size=64m",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
    "--pids-limit", "128", "--memory", "512m", "--cpus", "2",
    image, "node", "packages/harness-adapter/test/fixtures/container-run.mjs", id,
  );
}

test("each synthetic Run has its own container and stopping A leaves B available", { timeout: 50_000 }, async () => {
  const prefix = `gwork-e03-${randomUUID()}`;
  const a = `${prefix}-a`;
  const b = `${prefix}-b`;
  try {
    const starts = await Promise.allSettled([startContainer(a, "A"), startContainer(b, "B")]);
    for (const start of starts) {
      if (start.status === "rejected") throw start.reason;
    }
    await Promise.all([waitForOutput(a, "READY A"), waitForOutput(b, "READY B")]);
    for (const [container, own, other] of [[a, "A", "B"], [b, "B", "A"]]) {
      await docker("exec", container, "node", "-e", [
        "const fs = require('node:fs');",
        "const assert = require('node:assert/strict');",
        "const [own, other] = process.argv.slice(1);",
        "assert.equal(fs.readFileSync('/tmp/gwork-run/' + own, 'utf8'), own);",
        "assert.ok(!fs.existsSync('/tmp/gwork-run/' + other));",
      ].join(" "), own, other);
    }

    await docker("stop", "--time", "2", a);
    assert.equal((await status(a)).Status, "exited");
    assert.ok(!(await docker("logs", a)).includes("COMPLETED A"));
    assert.equal((await status(b)).Status, "running");
    await docker("exec", b, "node", "-e", "require('node:fs').writeFileSync('/tmp/gwork-run/release', 'B')");
    assert.equal(await docker("wait", b), "0");
    assert.ok((await docker("logs", b)).split("\n").includes("COMPLETED B"));
  } finally {
    const cleanup = await Promise.allSettled([docker("rm", "--force", a), docker("rm", "--force", b)]);
    for (const attempt of cleanup) {
      if (attempt.status === "rejected" && !attempt.reason.stderr?.includes("No such container")) {
        throw attempt.reason;
      }
    }
  }
});
