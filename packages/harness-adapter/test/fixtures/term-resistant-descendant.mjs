import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const name = "gwork-term-resistant-descendant";

export function apply() {
  const id = ["A", "B"].find((candidate) => existsSync(`/tmp/gwork-run/${candidate}`));
  if (!id) throw new Error("Missing per-Run fixture identity");

  const childCode = [
    "const fs = require('node:fs');",
    "const probe = '/probe';",
    `const id = ${JSON.stringify(id)};`,
    "process.on('SIGTERM', () => {});",
    "fs.writeFileSync(probe + '/descendant-started-' + id, String(process.pid));",
    "const waitForArm = () => { if (fs.existsSync(probe + '/arm-' + id)) { setTimeout(() => fs.writeFileSync(probe + '/descendant-late-' + id, 'still-alive'), 5000); return; } setTimeout(waitForArm, 20); };",
    "waitForArm();",
    "setInterval(() => {}, 1000);",
  ].join(" ");

  const child = spawn(process.execPath, ["-e", childCode], { stdio: "ignore" });
  child.once("error", (error) => console.error("GWork termination fixture failed to spawn", error));
  child.once("spawn", () => {
    const status = readFileSync(`/proc/${child.pid}/status`, "utf8");
    const parentPid = Number(status.match(/^PPid:\s+(\d+)$/mu)?.[1]);
    writeFileSync(`/probe/descendant-lineage-${id}.json`, JSON.stringify({
      dshPid: process.pid,
      childPid: child.pid,
      parentPid,
    }));
  });
  child.unref();
}
