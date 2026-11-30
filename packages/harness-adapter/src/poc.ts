import { HarnessClient, validatedSessionEvent } from "@deepseek-ai/dsh-sdk-client";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const restrictedPatch = fileURLToPath(
  new URL("../../../profiles/cloud/sdk-poc.patch.yml", import.meta.url),
);

interface LaunchOptions {
  workspace: string;
  home: string;
  fixturePort: number;
  fixturePath?: string;
  fixturePatch?: string;
}

export interface SourceEvent {
  sourceSeq: number;
  type: string;
  time: number;
  data: unknown;
}

/** SDK probe for synthetic inputs, with one session and at most one in-flight turn. */
export class DshPocRun {
  readonly #client: HarnessClient;
  readonly #workspace: string;
  readonly #sessionId: string;
  #busy = false;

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
      requestTimeoutMs: 15_000,
    });
  }

  async open(onRejection?: (toolName: string) => void): Promise<string> {
    this.#client.start();
    this.#client.onRequest(async (method, params) => {
      if (method !== "approval/request" || params.sessionId !== this.#sessionId ||
          typeof params.toolName !== "string") {
        throw new Error("Unexpected SDK request");
      }
      onRejection?.(params.toolName);
      return { outcome: "rejected" };
    });
    const { serverInfo } = await this.#client.initialize({
      cwd: this.#workspace,
      provider: "deepseek-official",
      model: "deepseek-v4-pro",
      maxTokens: 256,
      approvalRequests: true,
    });
    return serverInfo.name;
  }

  restoreHistory(): Promise<void> {
    return this.#client.resumeSession(this.#sessionId);
  }

  async prompt(text: string): Promise<{ messageId: string; events: SourceEvent[] }> {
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
    } finally {
      subscription.close();
      this.#busy = false;
    }
  }

  /** Settles only after the SDK confirms its owned CLI process exited. */
  async close(): Promise<void> {
    await this.#client.close();
  }
}
