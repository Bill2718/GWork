import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

async function waitForExit(name) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const state = await status(name);
    if (!state.Running) return state;
    await delay(50);
  }
  throw new Error(`Timeout waiting for ${name} to exit`);
}

async function waitForDescendant(directory, id) {
  const path = join(directory, `descendant-started-${id}`);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const pid = Number(await readFile(path, "utf8"));
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      return pid;
    } catch {
      await delay(50);
    }
  }
  throw new Error(`Timeout waiting for descendant probe ${id}`);
}

async function waitForLineage(directory, id) {
  const path = join(directory, `descendant-lineage-${id}.json`);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      await delay(50);
    }
  }
  throw new Error(`Timeout waiting for DSH descendant lineage ${id}`);
}

async function startContainer(name, id, sharedDirectory) {
  await docker(
    "run", "--detach", "--init", "--name", name, "--pull=never",
    "--mount", `type=bind,source=${sharedDirectory},target=/probe`,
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
  const probeRoot = await mkdtemp(join(tmpdir(), "gwork-container-stop-"));
  const probeA = join(probeRoot, "a");
  const probeB = join(probeRoot, "b");
  await Promise.all([mkdir(probeA), mkdir(probeB)]);
  await Promise.all([chmod(probeA, 0o777), chmod(probeB, 0o777)]);
  try {
    const starts = await Promise.allSettled([startContainer(a, "A", probeA), startContainer(b, "B", probeB)]);
    for (const start of starts) {
      if (start.status === "rejected") throw start.reason;
    }
    await Promise.all([waitForOutput(a, "READY A"), waitForOutput(b, "READY B")]);
    const [descendantA, descendantB] = await Promise.all([
      waitForDescendant(probeA, "A"),
      waitForDescendant(probeB, "B"),
    ]);
    const [lineageA, lineageB] = await Promise.all([
      waitForLineage(probeA, "A"),
      waitForLineage(probeB, "B"),
    ]);
    assert.ok(descendantA > 0 && descendantB > 0, "each Run must start its own TERM-resistant descendant in its PID namespace");
    assert.equal(lineageA.childPid, descendantA, "A probe process must be started by its DSH CLI");
    assert.equal(lineageA.parentPid, lineageA.dshPid, "A probe process must be a direct DSH CLI child");
    assert.equal(lineageB.childPid, descendantB, "B probe process must be started by its DSH CLI");
    assert.equal(lineageB.parentPid, lineageB.dshPid, "B probe process must be a direct DSH CLI child");
    for (const [container, own, other] of [[a, "A", "B"], [b, "B", "A"]]) {
      await docker("exec", container, "node", "-e", [
        "const fs = require('node:fs');",
        "const assert = require('node:assert/strict');",
        "const [own, other] = process.argv.slice(1);",
        "assert.equal(fs.readFileSync('/tmp/gwork-run/' + own, 'utf8'), own);",
        "assert.ok(!fs.existsSync('/tmp/gwork-run/' + other));",
      ].join(" "), own, other);
    }

    const armedAt = Date.now();
    await Promise.all([writeFile(join(probeA, "arm-A"), "arm"), writeFile(join(probeB, "arm-B"), "arm")]);
    await docker("stop", "--time", "2", a);
    assert.equal((await status(a)).Status, "exited");
    assert.ok(!(await docker("logs", a)).includes("COMPLETED A"));
    assert.equal((await status(b)).Status, "running");
    const markerDelayMs = 5_000;
    await delay(Math.max(0, markerDelayMs + 250 - (Date.now() - armedAt)));
    await assert.rejects(readFile(join(probeA, "descendant-late-A")), { code: "ENOENT" }, "stopping A must prevent its descendant's delayed marker");
    assert.equal(await readFile(join(probeB, "descendant-late-B"), "utf8"), "still-alive", "B's descendant must remain alive and finish its delayed marker");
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
    await rm(probeRoot, { recursive: true, force: true });
  }
});

test("an abrupt per-Run container kill removes its process tree without stopping B", { timeout: 50_000 }, async () => {
  const prefix = `gwork-e03-crash-${randomUUID()}`;
  const a = `${prefix}-a`;
  const b = `${prefix}-b`;
  const probeRoot = await mkdtemp(join(tmpdir(), "gwork-container-crash-"));
  const probeA = join(probeRoot, "a");
  const probeB = join(probeRoot, "b");
  await Promise.all([mkdir(probeA), mkdir(probeB)]);
  await Promise.all([chmod(probeA, 0o777), chmod(probeB, 0o777)]);
  try {
    const starts = await Promise.allSettled([startContainer(a, "A", probeA), startContainer(b, "B", probeB)]);
    for (const start of starts) {
      if (start.status === "rejected") throw start.reason;
    }
    await Promise.all([waitForOutput(a, "READY A"), waitForOutput(b, "READY B")]);
    const [descendantA, descendantB] = await Promise.all([
      waitForDescendant(probeA, "A"),
      waitForDescendant(probeB, "B"),
    ]);
    const [lineageA, lineageB] = await Promise.all([
      waitForLineage(probeA, "A"),
      waitForLineage(probeB, "B"),
    ]);
    assert.ok(descendantA > 0 && descendantB > 0);
    assert.equal(lineageA.parentPid, lineageA.dshPid, "A's probe process must be a direct DSH CLI child");
    assert.equal(lineageB.parentPid, lineageB.dshPid, "B's probe process must be a direct DSH CLI child");
    const armedAt = Date.now();
    await Promise.all([writeFile(join(probeA, "arm-A"), "arm"), writeFile(join(probeB, "arm-B"), "arm")]);
    await docker("kill", "--signal", "KILL", a);
    const exitState = await waitForExit(a);
    assert.equal(exitState.Status, "exited");
    assert.ok(exitState.ExitCode !== 0, "the crash probe must be an abnormal exit");
    assert.ok(!(await docker("logs", a)).includes("COMPLETED A"));
    assert.equal((await status(b)).Status, "running", "B must remain available after A crashes");

    const markerDelayMs = 5_000;
    await delay(Math.max(0, markerDelayMs + 250 - (Date.now() - armedAt)));
    await assert.rejects(readFile(join(probeA, "descendant-late-A")), { code: "ENOENT" }, "A's descendant must not survive an abrupt container kill");
    assert.equal(await readFile(join(probeB, "descendant-late-B"), "utf8"), "still-alive", "B's descendant must remain available");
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
    await rm(probeRoot, { recursive: true, force: true });
  }
});
