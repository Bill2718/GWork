import { HarnessClient, validatedSessionEvent } from "@deepseek-ai/dsh-sdk-client";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const restrictedPatch = fileURLToPath(
  new URL("../../../profiles/cloud/sdk-poc.patch.yml", import.meta.url),
);

const requestTimeoutMs = 15_000;

interface LaunchOptions {
  workspace: string;
  home: string;
  fixturePort: number;
  fixturePath?: string;
  fixturePatch?: string;
  requestTimeoutMs?: number;
  initializeTimeoutMs?: number;
}

export interface SourceEvent {
  sourceSeq: number;
  type: string;
  time: number;
  data: unknown;
}

interface ApprovalRequest {
  toolName: string;
  callId?: string;
}

interface ApprovalOptions {
  timeoutMs: number;
  decide: (
    request: ApprovalRequest,
    signal: AbortSignal,
  ) => Promise<"allowed-once" | "rejected"> | "allowed-once" | "rejected";
}

async function decideBeforeDeadline(
  approval: ApprovalOptions,
  request: ApprovalRequest,
  closing: AbortSignal,
): Promise<"allowed-once" | "rejected" | "cancelled"> {
  const deadline = performance.now() + approval.timeoutMs;
  const expiry = new AbortController();
  const signal = AbortSignal.any([closing, expiry.signal]);
  if (signal.aborted) return "cancelled";
  const cancelled = Promise.withResolvers<"cancelled">();
  const cancel = () => cancelled.resolve("cancelled");
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => expiry.abort(), approval.timeoutMs);
  try {
    const decision = Promise.resolve().then(() => approval.decide(request, signal));
    const outcome = await Promise.race([decision, cancelled.promise]);
    if (signal.aborted || performance.now() >= deadline) {
      expiry.abort();
      return "cancelled";
    }
    return outcome === "allowed-once" ? outcome : "rejected";
  } catch {
    return signal.aborted ? "cancelled" : "rejected";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

/** SDK probe for synthetic inputs, with one session and at most one in-flight turn. */
export class DshPocRun {
  readonly #client: HarnessClient;
  readonly #workspace: string;
  readonly #sessionId: string;
  readonly #requestTimeoutMs: number;
  readonly #closing = new AbortController();
  #busy = false;
  #openStarted = false;
  #opening = false;

  constructor(options: LaunchOptions, sessionId: string) {
    if (!isAbsolute(options.workspace) || !isAbsolute(options.home)) {
      throw new Error("The workspace and Harness home must be absolute paths");
    }
    if (!Number.isInteger(options.fixturePort) || options.fixturePort < 1 || options.fixturePort > 65535) {
      throw new Error("Invalid loopback fixture port");
    }
    const fixturePath = options.fixturePath ?? "";
    if (fixturePath && !/^\/[A-Za-z0-9_-]+$/u.test(fixturePath)) {
      throw new Error("Invalid loopback fixture path");
    }
    this.#workspace = options.workspace;
    this.#sessionId = sessionId;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? requestTimeoutMs;
    if (!Number.isInteger(this.#requestTimeoutMs) || this.#requestTimeoutMs < 1) {
      throw new Error("Invalid SDK request timeout");
    }
    const patches = [restrictedPatch];
    if (options.fixturePatch) patches.push(options.fixturePatch);
    this.#client = new HarnessClient({
      profile: "sdk-minimal",
      processCwd: options.workspace,
      dshHome: options.home,
      patches,
      env: {
        HOME: options.home,
        DEEPSEEK_API_KEY: "gwork-synthetic-fixture",
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${options.fixturePort}${fixturePath}`,
        DSH_TELEMETRY_DISABLED: "1",
        // Map the locked native binding from its package, so the workspace can be noexec.
        NARB_DISABLE_NATIVE_CACHE: "1",
      },
      requestTimeoutMs: this.#requestTimeoutMs,
      initializeTimeoutMs: options.initializeTimeoutMs,
    });
  }

  async open(approval?: ApprovalOptions): Promise<string> {
    if (approval && (!Number.isInteger(approval.timeoutMs) ||
        approval.timeoutMs < 1 || approval.timeoutMs >= this.#requestTimeoutMs)) {
      throw new Error("Approval deadline must precede the SDK request timeout");
    }
    if (this.#openStarted) throw new Error("SDK runtime has already been opened");
    this.#openStarted = true;
    this.#opening = true;
    try {
      this.#client.start();
      this.#client.onRequest(async (method, params) => {
        if (method !== "approval/request" || params.sessionId !== this.#sessionId ||
            typeof params.toolName !== "string") {
          throw new Error("Unexpected SDK request");
        }
        if (!approval) return { outcome: "rejected" };
        const request = {
          toolName: params.toolName,
          callId: typeof params.callId === "string" ? params.callId : undefined,
        };
        return { outcome: await decideBeforeDeadline(approval, request, this.#closing.signal) };
      });
      const { serverInfo } = await this.#client.initialize({
        cwd: this.#workspace,
        provider: "deepseek-official",
        model: "deepseek-v4-pro",
        maxTokens: 256,
        approvalRequests: true,
      });
      return serverInfo.name;
    } catch (error) {
      return await this.#closeAfterFailure(error);
    } finally {
      this.#opening = false;
    }
  }

  async restoreHistory(): Promise<void> {
    if (!this.#openStarted || this.#opening) throw new Error("SDK runtime has not finished opening");
    if (this.#busy) throw new Error("An SDK turn is already active");
    this.#busy = true;
    try {
      await this.#client.resumeSession(this.#sessionId);
    } catch (error) {
      return await this.#closeAfterFailure(error);
    } finally {
      this.#busy = false;
    }
  }

  async prompt(text: string): Promise<{ messageId: string; events: SourceEvent[] }> {
    if (!this.#openStarted || this.#opening) throw new Error("SDK runtime has not finished opening");
    if (this.#busy) throw new Error("An SDK turn is already active");
    this.#busy = true;
    const subscription = this.#client.subscribe(
      ({ method, params }) => method === "session.event" && params.sessionId === this.#sessionId,
    );
    try {
      const messageId = await this.#client.prompt(this.#sessionId, [{ type: "text", text }]);
      await this.#client.request("session/wait", { sessionId: this.#sessionId });
      const events: SourceEvent[] = [];
      for (let notification = subscription.tryNext(); notification; notification = subscription.tryNext()) {
        const { seq, type, time, data } = validatedSessionEvent(notification.params.event);
        events.push({ sourceSeq: seq, type, time, data });
      }
      return { messageId, events };
    } catch (error) {
      return await this.#closeAfterFailure(error);
    } finally {
      subscription.close();
      this.#busy = false;
    }
  }

  async #closeAfterFailure(error: unknown): Promise<never> {
    try {
      await this.close();
    } catch (closeError) {
      throw new AggregateError([error, closeError], "SDK request failed and runtime exit was not confirmed");
    }
    throw error;
  }

  /** Settles only after the SDK confirms its owned CLI process exited. */
  async close(): Promise<void> {
    this.#closing.abort();
    await this.#client.close();
  }
}
