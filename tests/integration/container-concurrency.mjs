import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const docker = async (...args) => (await exec("docker", args, { timeout: 25_000 })).stdout.trim();
const image = process.argv[2] ?? "gwork-dsh-smoke:0.2.2-rc.5";
const script = "packages/harness-adapter/test/fixtures/concurrent-run.mjs";
const fixture = fileURLToPath(new URL(`../../${script}`, import.meta.url));
const mib = 1024 ** 2;
const memoryMiB = 96;
const count = Number(process.env.GWORK_T12_COUNT ?? "20");
assert.ok(Number.isInteger(count) && count >= 2 && count <= 20, "Use a Run count from 2 through 20");
const holdMs = count === 2 ? 1_000 : 30_000;
const cpuPeriod = "25000 100000";
const pidLimit = "64";
const prefix = `gwork-t12-${randomUUID()}`;
const runs = Array.from({ length: count }, (_, index) => {
  const id = `run-${String(index + 1).padStart(2, "0")}`;
  return { id, name: `${prefix}-${id}` };
});

async function inBatches(items, operation, signal) {
  const output = [];
  for (let offset = 0; offset < items.length; offset += 4) {
    signal?.throwIfAborted();
    const results = await Promise.allSettled(items.slice(offset, offset + 4).map(operation));
    for (const item of results) {
      if (item.status === "rejected") throw item.reason;
      output.push(item.value);
    }
  }
  return output;
}

async function awaitReady(run, signal) {
  const deadline = performance.now() + 25_000;
  while (performance.now() < deadline) {
    if ((await docker("logs", run.name)).split("\n").includes(`READY ${run.id}`)) return;
    assert.equal(await docker("inspect", "--format", "{{.State.Running}}", run.name), "true", `${run.id} exited before readiness`);
    await delay(200, undefined, { signal });
  }
  assert.fail(`Timed out waiting for ${run.id} model stream`);
}

async function checkRunning({ id, name, runtime }) {
  assert.equal(await docker("inspect", "--format", "{{.State.Running}} {{.HostConfig.NetworkMode}} {{.HostConfig.Runtime}}", name), `true none ${runtime}`);
  const actual = await docker("exec", name, "sh", "-c", [
    "id -u;",
    "cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.swap.max /sys/fs/cgroup/cpu.max /sys/fs/cgroup/pids.max;",
    "cat /tmp/gwork-concurrent/identity;",
    "test ! -e /tmp/gwork-concurrent/release",
  ].join(" "));
  assert.deepEqual(actual.split("\n"), ["1000", String(memoryMiB * mib), "0", cpuPeriod, pidLimit, id]);
}

async function release({ id, name }) {
  await docker("exec", name, "sh", "-c", 'printf "%s" "$1" > /tmp/gwork-concurrent/release', "-", id);
}

async function result({ id, name }) {
  assert.equal(await docker("wait", name), "0", `${id} must exit normally`);
  const lines = (await docker("logs", name)).split("\n");
  const evidence = JSON.parse(lines.at(-1));
  assert.equal(evidence.id, id);
  assert.equal(evidence.reply, `Synthetic reply for ${id}`);
  assert.ok(evidence.holdMs >= holdMs, `${id} did not hold its stream long enough`);
  assert.ok(evidence.peak <= memoryMiB * mib, `${id} exceeded its memory ceiling`);
  return evidence;
}

async function cleanup() {
  async function remove(id) {
    // Try every resource even when one attempt fails. Recheck by the unique label.
    await docker("rm", "--force", id).catch(() => {});
  }
  const left = () => docker("ps", "-aq", "--filter", `label=com.gwork.t12=${prefix}`);
  await inBatches(runs, ({ name }) => remove(name));
  const retry = await left();
  if (retry) await inBatches(retry.split("\n"), remove);
  assert.equal(await left(), "", "The probe left Docker containers behind");
}

test(`run ${count} isolated DSH streams concurrently under container resource limits`, { timeout: 170_000 }, async ({ signal }) => {
  const contentId = await docker("image", "inspect", "--format", "{{.Id}}", image);
  assert.match(contentId, /^sha256:[0-9a-f]{64}$/u);
  const runtime = await docker("info", "--format", "{{.DefaultRuntime}}");
  assert.ok(runtime, "Docker did not report its default OCI runtime");
  const available = await docker(
    "run", "--rm", "--pull=never", "--network", "none", "--read-only", "--user", "1000:1000",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--memory", "16m", "--pids-limit", "16",
    contentId, "cat", "/proc/meminfo",
  );
  const availableKiB = Number(available.match(/^MemAvailable:\s+(\d+) kB$/mu)?.[1]);
  const availableMiB = Math.floor(availableKiB / 1024);
  const requiredMiB = count * memoryMiB + 768;
  assert.ok(availableMiB >= requiredMiB, `Docker VM has ${availableMiB} MiB available and needs ${requiredMiB} MiB for ${count} Runs with the reserve`);
  let evidence;
  try {
    await inBatches(runs, async ({ id, name }) => {
      await docker(
        "run", "--detach", "--init", "--name", name, "--label", `com.gwork.t12=${prefix}`, "--pull=never",
        "--network", "none", "--read-only", "--user", "1000:1000",
        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,mode=1777,size=32m",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--pids-limit", pidLimit,
        "--memory", `${memoryMiB}m`, "--memory-swap", `${memoryMiB}m`, "--cpus", "0.25",
        "--mount", `type=bind,source=${fixture},target=/app/${script},readonly`,
        contentId, "node", script, id,
      );
      await awaitReady({ id, name }, signal);
    }, signal);
    const overlapStart = performance.now();
    const check = (run) => checkRunning({ ...run, runtime });
    await inBatches(runs, check, signal);
    await delay(Math.max(0, holdMs + 50 - (performance.now() - overlapStart)), undefined, { signal });
    await inBatches(runs, check, signal);
    const overlapMs = Math.round(performance.now() - overlapStart);

    const [first, ...remaining] = runs;
    signal.throwIfAborted();
    await release(first);
    const firstResult = await result(first);
    await inBatches(remaining, check, signal);
    await inBatches(remaining, release, signal);
    const completed = [firstResult, ...await inBatches(remaining, result, signal)];
    assert.equal(new Set(completed.map(({ reply }) => reply)).size, count);
    evidence = {
      image: contentId, runtime, model: "loopback-messages-fixture", overlapMs,
      runs: count, completed: completed.length, stillHeldWhenFirstCompleted: remaining.length,
      memoryCeilingMiB: memoryMiB, memoryPeakBytes: Math.max(...completed.map(({ peak }) => peak)),
      dockerAvailableBeforeMiB: availableMiB,
    };
  } finally {
    await cleanup();
  }
  console.log(JSON.stringify({ ...evidence, cleanupVerified: true }));
});
