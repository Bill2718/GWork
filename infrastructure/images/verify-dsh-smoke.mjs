import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

const cgroupLimit = (name) => readFileSync(`/sys/fs/cgroup/${name}`, "utf8").trim();

assert.equal(process.getuid(), 1000);
assert.ok(Object.values(networkInterfaces()).flat().every((address) => address.internal));
assert.throws(() => writeFileSync("/app/.gwork-read-only-probe", ""), { code: "EROFS" });
assert.ok(!existsSync("/var/run/docker.sock"));
assert.match(readFileSync("/proc/self/status", "utf8"), /^NoNewPrivs:\s+1$/m);
assert.equal(cgroupLimit("pids.max"), "128");
assert.equal(cgroupLimit("memory.max"), "536870912");
assert.equal(cgroupLimit("cpu.max"), "200000 100000");
console.log("8 Linux container restrictions verified");
