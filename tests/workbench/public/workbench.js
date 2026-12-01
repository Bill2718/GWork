import { applyRunEvent, createRunProjection } from "/task-events/projector.js";

const byId = (id) => document.getElementById(id);
const statusLabels = new Map([
  ["CREATED", "已创建"],
  ["QUEUED", "排队中"],
  ["STARTING", "正在启动"],
  ["RUNNING", "执行中"],
  ["AWAITING_APPROVAL", "等待审批"],
  ["CANCELLING", "正在停止"],
  ["SUCCEEDED", "已完成"],
  ["FAILED", "执行失败"],
  ["CANCELLED", "已停止"],
  ["INTERRUPTED", "执行中断"],
]);
const terminalStatuses = new Set(["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);
const eventLabels = new Map([
  ["run.created", "创建 Run"],
  ["run.queued", "进入队列"],
  ["run.starting", "启动 DSH Runtime"],
  ["run.started", "开始执行"],
  ["artifact.created", "生成成果文件"],
  ["run.finished", "执行结束"],
]);
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const outputBreakpoint = window.matchMedia("(max-width: 1060px)");
const storageKey = "gwork.weekly-workbench.v1";

function restore() {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) ?? {};
  } catch {
    return {};
  }
}

let { runId: savedRunId, requestId } = restore();
let current;
let submitting = false;

function remember() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ runId: savedRunId, requestId }));
  } catch {
    // The current page can still run when browser storage is unavailable.
  }
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function view(name, focus = true) {
  const execution = name === "execution";
  byId("home").hidden = execution;
  byId("execution").hidden = !execution;
  byId("page-label").textContent = execution ? "任务执行" : "新建任务";
  const active = execution ? "nav-run" : "nav-home";
  const inactive = execution ? "nav-home" : "nav-run";
  byId(active).setAttribute("aria-current", "page");
  byId(inactive).removeAttribute("aria-current");
  if (focus) byId(execution ? "run-title" : "home-title").focus();
}

function setOutput(open, moveFocus = false) {
  const panel = byId("output");
  const toggle = byId("toggle-output");
  panel.hidden = !open;
  byId("workspace-grid").classList.toggle("output-closed", !open);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "收起成果" : "查看成果";
  if (moveFocus) (open ? byId("output-title") : toggle).focus();
}

function feedback(node, text, error = false) {
  node.hidden = !text;
  if (node.textContent !== text) node.textContent = text;
  node.dataset.error = String(error);
}

function connection(text, allowRetry = false) {
  feedback(byId("connection-state"), text, allowRetry);
  byId("retry-connection").hidden = !allowRetry;
}

function runStatus(run) {
  const { snapshot, projection } = run;
  if (!snapshot) return undefined;
  return snapshot.lastSeq > projection.lastSeq || terminalStatuses.has(snapshot.status)
    ? snapshot.status
    : projection.status;
}

function syncSubmit() {
  const button = byId("submit-task");
  const active = current && !terminalStatuses.has(runStatus(current));
  button.disabled = submitting || (active && !requestId);
  button.textContent = submitting ? "正在提交…" : requestId ? "重试提交" : "提交任务";
}

function renderStatus(run) {
  const status = runStatus(run);
  const node = byId("run-state");
  const label = statusLabels.get(status) ?? "正在查询";
  if (node.textContent !== label) node.textContent = label;
  node.dataset.status = status ?? "";
  syncSubmit();
}

function renderArtifacts(run) {
  const { artifacts, preview, status, artifactError } = run.snapshot;
  const list = byId("artifacts");
  list.replaceChildren();
  for (const artifact of artifacts) {
    if (typeof artifact.name !== "string" || !/^[\w.-]+\.(docx|xlsx|pptx|pdf)$/u.test(artifact.name)) continue;
    const item = element("li");
    const description = element("div");
    const title = element("strong", artifact.label ?? artifact.name);
    const name = element("code", artifact.name);
    description.append(title, name);
    if (artifact.sha256) {
      const digest = element("details");
      digest.append(element("summary", "SHA-256"), element("code", artifact.sha256));
      description.append(digest);
    }
    const download = element("a", "下载");
    download.href = `${run.path}/files/${encodeURIComponent(artifact.name)}`;
    download.download = artifact.name;
    download.setAttribute("aria-label", `下载 ${artifact.label ?? artifact.name}`);
    item.append(description, download);
    list.append(item);
  }
  list.hidden = !list.childElementCount;
  const message = byId("output-message");
  message.hidden = !list.hidden;
  if (artifactError) message.textContent = "成果校验失败，当前不可下载。";
  else message.textContent = terminalStatuses.has(status) ? "此 Run 暂无可下载成果。" : "执行结束后，可在这里查看经校验的成果。";
  byId("preview").hidden = !preview;
  if (!preview) return;

  byId("metric-total").textContent = preview.total;
  byId("metric-completed").textContent = preview.completed;
  byId("metric-risks").textContent = preview.risks.length;
  byId("risks").replaceChildren(...preview.risks.map((risk) => {
    const item = element("li");
    item.append(element("strong", `${risk.id} ${risk.name}`), element("p", `${risk.owner} · ${risk.due}`), element("code", risk.source));
    return item;
  }));
  byId("decisions").replaceChildren(...preview.decisions.map((decision) => {
    const item = element("li", decision.text);
    item.append(element("code", decision.source));
    return item;
  }));
  if (!preview.risks.length) byId("risks").append(element("li", "无逾期风险。"));
  if (!preview.decisions.length) byId("decisions").append(element("li", "无会议决定。"));
}

function appendEvent(event) {
  const item = element("li");
  item.dataset.seq = String(event.seq);
  const content = element("div");
  content.append(element("strong", eventLabels.get(event.type) ?? event.type));
  const detail = event.type === "artifact.created"
    ? event.payload?.label ?? event.payload?.name
    : event.type === "run.finished" ? statusLabels.get(event.payload?.status) : undefined;
  if (detail) content.append(element("p", detail));
  const at = element("time", clock.format(new Date(event.at)));
  at.dateTime = event.at;
  item.append(content, at);
  byId("timeline-empty").hidden = true;
  byId("timeline").append(item);
}

function closeStream(run) {
  run.stream?.close();
  run.stream = undefined;
}

function finishReplay(run) {
  if (!terminalStatuses.has(run.snapshot?.status) || run.projection.lastSeq < run.snapshot.lastSeq) return false;
  closeStream(run);
  connection("");
  return true;
}

function connect(run) {
  closeStream(run);
  if (finishReplay(run)) return;
  connection(run.projection.lastSeq ? "正在恢复事件连接。" : "正在连接执行事件。");
  const stream = new EventSource(`${run.path}/events`);
  run.stream = stream;

  stream.onopen = () => {
    if (run.stream === stream) connection("");
  };
  stream.onmessage = (message) => {
    if (run.stream !== stream) return;
    let event;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    const result = applyRunEvent(run.projection, event);
    if (result.reason === "sequence-gap") {
      closeStream(run);
      connection("执行记录有缺失，请重新连接并补发。", true);
      return;
    }
    if (!result.cursorAdvanced) return;
    appendEvent(event);
    renderStatus(run);
    if (finishReplay(run)) return;
    if (terminalStatuses.has(runStatus(run)) && !terminalStatuses.has(run.snapshot.status)) void loadRun(run);
  };
  stream.onerror = () => {
    if (run.stream !== stream || finishReplay(run)) return;
    if (stream.readyState === EventSource.CONNECTING) {
      connection("事件连接中断，正在重连。");
    } else {
      connection("无法连接执行事件。", true);
    }
  };
}

async function loadRun(run) {
  try {
    const response = await fetch(run.path, { cache: "no-store" });
    if (current !== run) return false;
    if (response.status === 404) {
      closeStream(run);
      current = undefined;
      savedRunId = undefined;
      remember();
      byId("recent-task").hidden = true;
      byId("artifacts").hidden = true;
      byId("preview").hidden = true;
      byId("output-message").hidden = false;
      byId("output-message").textContent = "提交任务后，可在这里查看经校验的成果。";
      view("home");
      syncSubmit();
      feedback(byId("submit-feedback"), "当前任务记录不可用。", true);
      return false;
    }
    if (!response.ok) throw new Error("Run request failed");
    const snapshot = await response.json();
    if (current !== run) return false;
    if (snapshot.runId !== run.id || !statusLabels.has(snapshot.status)) throw new Error("Run snapshot invalid");
    run.projection ??= createRunProjection(snapshot.taskId, run.id);
    run.snapshot = snapshot;
    renderStatus(run);
    renderArtifacts(run);
    finishReplay(run);
    return true;
  } catch {
    if (current !== run) return false;
    if (!run.snapshot) byId("run-state").textContent = "任务状态待确认";
    connection("无法读取任务详情。", true);
    return false;
  }
}

async function openRun(id, focus = true) {
  if (current) closeStream(current);
  const run = { id, path: `/api/runs/${encodeURIComponent(id)}` };
  current = run;
  byId("recent-task").hidden = false;
  byId("run-id").textContent = id;
  byId("timeline").replaceChildren();
  byId("timeline-empty").hidden = false;
  byId("artifacts").hidden = true;
  byId("preview").hidden = true;
  byId("output-message").hidden = false;
  byId("output-message").textContent = "正在读取任务成果。";
  connection("");
  renderStatus(run);
  view("execution", focus);
  if (await loadRun(run)) connect(run);
}

byId("task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (byId("submit-task").disabled) return;
  submitting = true;
  try {
    requestId ??= crypto.randomUUID();
    remember();
    syncSubmit();
    feedback(byId("submit-feedback"), "");
    const response = await fetch("/api/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId }),
    });
    if (!response.ok) throw new Error("Run submission failed");
    const { runId } = await response.json();
    if (typeof runId !== "string" || !runId) throw new Error("Run ID unavailable");
    savedRunId = runId;
    requestId = undefined;
    remember();
    await openRun(runId);
  } catch {
    feedback(byId("submit-feedback"), "提交结果待确认。可使用同一请求重试。", true);
  } finally {
    submitting = false;
    syncSubmit();
  }
});

byId("nav-home").addEventListener("click", () => {
  view("home");
  if (byId("submit-task").disabled && !submitting) feedback(byId("submit-feedback"), "当前任务仍在执行。");
  else if (!requestId) feedback(byId("submit-feedback"), "");
});
byId("nav-run").addEventListener("click", () => view("execution"));
byId("retry-connection").addEventListener("click", async () => {
  const run = current;
  if (run && await loadRun(run)) connect(run);
});
byId("toggle-output").addEventListener("click", () => {
  const open = byId("output").hidden;
  setOutput(open, open && outputBreakpoint.matches);
});
byId("hide-output").addEventListener("click", () => setOutput(false, true));
outputBreakpoint.addEventListener("change", ({ matches }) => setOutput(!matches));

setOutput(!outputBreakpoint.matches);
syncSubmit();
if (typeof savedRunId === "string" && savedRunId) void openRun(savedRunId, false);
