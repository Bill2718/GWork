import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DshPocRun } from "../../packages/harness-adapter/dist/poc.js";
import { writeReply } from "../../packages/harness-adapter/test/fixtures/messages.mjs";
import { weeklyArtifacts } from "./weekly-artifact-catalog.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const fixture = join(root, "tests/fixtures/project-weekly");
const inputNames = ["progress.csv", "meeting.md", "model-reply.json"];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The CSV fixture uses unquoted, comma-free fields and ISO calendar dates.
function expectedFromSources(progress, meeting) {
  const [header, ...lines] = progress.trimEnd().split("\n");
  assert.equal(header, "id,name,owner,due,status");
  const asOf = meeting.match(/^统计日期 (\d{4}-\d{2}-\d{2})$/mu)?.[1];
  assert.ok(asOf, "Meeting fixture must specify the report date");
  const rows = lines.map((line) => {
    const [id, name, owner, due, status] = line.split(",");
    return { id, name, owner, due, status };
  });
  const completed = rows.filter(({ status }) => status === "已完成").length;
  const risks = rows.filter(({ due, status }) => due < asOf && status !== "已完成")
    .map(({ id, name, owner, due }) => ({ id, name, owner, due, source: `progress.csv#${id}` }));
  const decisions = [...meeting.matchAll(/^- (D-\d+) (.+)$/gmu)]
    .map(([, id, text]) => ({ text, source: `meeting.md#${id}` }));
  return { title: "办公协作试点项目周报", asOf, total: rows.length, completed, risks, decisions };
}

async function collectResponse(workspace, progress, meeting, reply) {
  let requestCount = 0;
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    requestCount += 1;
    try {
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 64 * 1024) throw new Error("Unexpected fixture request size");
      }
      const { messages, tools } = JSON.parse(body);
      assert.deepEqual(tools ?? [], []);
      const last = messages.at(-1);
      assert.equal(last.role, "user");
      const text = typeof last.content === "string" ? last.content
        : last.content.filter((block) => block.type === "text").map((block) => block.text).join("");
      assert.ok(text.includes(progress) && text.includes(meeting));
      response.writeHead(200, { "content-type": "text/event-stream" });
      writeReply(response, { type: "text", text: reply });
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  try {
    const run = new DshPocRun({
      workspace, home: join(workspace, "dsh"), fixturePort: server.address().port,
    }, "gwork-project-weekly");
    try {
      const runtime = await run.open();
      assert.equal(runtime, "deepseek-harness-sdk-runtime");
      const { events, messageId } = await run.prompt(
        "根据以下项目进度和会议记录整理周报。风险为统计日期前到期但尚未完成的事项。"
          + "保留进度行和会议决定的来源编号。返回周报结构化 JSON。\n"
          + `\nprogress.csv\n${progress}\nmeeting.md\n${meeting}`,
      );
      assert.equal(requestCount, 1);
      assert.ok(messageId);
      assert.ok(events.every(({ sourceSeq }, index) =>
        Number.isSafeInteger(sourceSeq) && (index === 0 || sourceSeq > events[index - 1].sourceSeq)));
      const terminal = events.findLast(({ type }) => type === "turn/end");
      assert.equal(terminal?.data.reason.kind, "completed");
      const assistant = events.findLast(({ type }) => type === "assistant/message");
      assert.ok(assistant && assistant.sourceSeq < terminal.sourceSeq);
      const payload = assistant.data.message.content.filter(({ type }) => type === "text")
        .map(({ text }) => text).join("");
      return {
        payload: JSON.parse(payload), runtime, messageId,
        terminal: { sourceSeq: terminal.sourceSeq, reason: terminal.data.reason.kind },
        events: events.map(({ sourceSeq, type }) => ({ sourceSeq, type })),
      };
    } finally {
      await run.close();
    }
  } finally {
    const closed = new Promise((done) => server.close(done));
    server.closeAllConnections();
    await closed;
  }
}

async function main(output) {
  const inputs = await Promise.all(inputNames.map((name) => readFile(join(fixture, name))));
  const [progress, meeting, reply] = inputs.map((bytes) => bytes.toString("utf8"));
  const lock = JSON.parse(await readFile(join(root, "versions.lock"), "utf8"));
  for (const dependency of [lock.dsh.cli, lock.dsh.sdk]) {
    const [name, version] = dependency.split(/@(?=[^@]+$)/u);
    const path = join(root, "packages/harness-adapter/node_modules", name, "package.json");
    assert.equal(JSON.parse(await readFile(path, "utf8")).version, version);
  }

  const workspace = await mkdtemp(join(tmpdir(), "gwork-project-weekly-"));
  try {
    await mkdir(output, { mode: 0o700 });
    try {
      const { payload, ...sdk } = await collectResponse(workspace, progress, meeting, reply);
      assert.deepEqual(payload, expectedFromSources(progress, meeting));
      const responseFile = join(workspace, "response.json");
      await writeFile(responseFile, JSON.stringify(payload), { mode: 0o600, flag: "wx" });
      const { stdout } = await exec("uv", [
        "run", "--project", "skills/procurement-report", "--frozen", "--python", lock.syntheticProcurement.python,
        "python", "tests/integration/weekly-office-artifacts.py", "--response", responseFile, "--out", output,
      ], { cwd: root, timeout: 60_000 });
      const readback = JSON.parse(stdout);
      assert.deepEqual(readback, {
        docx: true, xlsx: true, pptx: true, pdf: true,
        risks: payload.risks.length, decisions: payload.decisions.length,
      });
      const outputEvidence = await Promise.all(weeklyArtifacts.map(async ({ name }) => {
        const bytes = await readFile(join(output, name));
        return { file: name, sha256: digest(bytes), size: bytes.length };
      }));
      for (const [index, name] of inputNames.entries()) {
        assert.deepEqual(await readFile(join(fixture, name)), inputs[index], "Input fixture changed");
      }
      const evidence = {
        scenario: "project-weekly",
        artifactSchemaVersion: 2,
        model: "synthetic-messages-loopback",
        node: process.version,
        dsh: { tag: lock.dsh.tag, cli: lock.dsh.cli, sdk: lock.dsh.sdk },
        sdk,
        input: inputNames.map((file, index) => ({ file, sha256: digest(inputs[index]) })),
        checks: { sourceFactsMatch: true, inputFilesUnchanged: true, readback },
        report: payload,
        artifacts: outputEvidence,
      };
      await writeFile(join(output, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
      console.log(`周报 POC 通过。证据 ${join(output, "evidence.json")}`);
    } catch (error) {
      await rm(output, { recursive: true, force: true });
      throw error;
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

if (process.argv.length !== 3) {
  console.error("Usage: node tests/integration/project-weekly-poc.mjs <new-output-directory>");
  process.exitCode = 2;
} else {
  await main(resolve(process.argv[2]));
}
