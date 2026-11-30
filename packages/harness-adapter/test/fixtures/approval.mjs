import { writeFile } from "node:fs/promises";

export const name = "gwork-approval-fixture";
export const inject = ["approval"];

export function apply(ctx) {
  ctx.on("agent/pre-step", async ({ agent, signal }, next) => {
    const outcome = await ctx.approval.request({
      agent,
      signal,
      toolName: "gwork-fixture-operation",
      reason: "Exercise the SDK approval wire with synthetic data",
    });
    if (outcome === "allowed-once") {
      await writeFile("approved-operation.txt", "allowed-once", { flag: "wx" });
    }
    return next();
  });
}
