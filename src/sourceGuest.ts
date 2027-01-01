import { ThemeVm, type ThemeVmModule } from "toneply-native";
import { sourceActive, sourceJSON, sourceObject, sourceTask,
  type SourceOptions, type SourceRequest, type SourceRuntime } from "./sourceRuntime";

type Data = Record<string, unknown>;
export const sourceLimit = 240 * 1024;
const messageLimit = 128 * 1024;
const failed = () => Error("音源无法执行此操作。");

export function validSourceCode(text: unknown): text is string {
  return typeof text === "string" && text.length <= sourceLimit && !!text.trim() &&
    !/[\u0000\ud800-\udfff]/u.test(text) && new TextEncoder().encode(text).length <= sourceLimit;
}

function check(value: unknown): asserts value {
  if (!value) throw failed();
}

async function storage(runtime: SourceRuntime, message: unknown, signal: AbortSignal) {
  const { op, name, value } = sourceObject(message, ["op", "name", "value"]);
  check(typeof name === "string");
  if (op === "set") await runtime.set(name, value, signal);
  else {
    check(value === undefined);
    if (op === "get") return { value: await runtime.get(name, signal) };
    check(op === "remove");
    await runtime.remove(name, signal);
  }
  return { value: null };
}

// ThemeVm is the existing bare QuickJS runner. Each open creates a new VM
// with no host bindings, module loader or shared objects. Only JSON strings
// cross this boundary. Even the adapter around the expression runs inside it.
export class SourceGuest {
  private readonly source: string;
  private readonly lifetime = new AbortController();
  private owner?: AbortSignal;
  private handle?: string;
  private retained = false;
  private tail = Promise.resolve();
  private waiting = 0;

  constructor(sourceText: string, private readonly runtime: SourceRuntime,
              private readonly vm: Pick<ThemeVmModule, "openSource" | "call" | "close"> = ThemeVm) {
    check(validSourceCode(sourceText));
    this.source = "((run) => text => JSON.stringify(run(JSON.parse(text))))((\n" + sourceText + "\n))";
  }

  private readonly close = () => {
    this.owner?.removeEventListener("abort", this.close);
    this.owner = undefined;
    const handle = this.handle, retained = this.retained;
    this.handle = undefined;
    this.retained = false;
    if (handle) this.vm.close(handle);
    if (retained) this.runtime.guestReset();
  };

  private async open(signal: AbortSignal) {
    if (this.handle) return this.handle;
    const id = await this.vm.openSource(this.source);
    if (signal.aborted) {
      this.vm.close(id);
      throw failed();
    }
    this.owner = this.runtime.signal;
    this.owner.addEventListener("abort", this.close, { once: true });
    this.handle = id;
    return id;
  }

  async invoke(operation: string, input: Data, signal?: AbortSignal,
               options?: SourceOptions & { retain?: boolean }): Promise<Data> {
    check(this.waiting < 8 && typeof operation === "string" && /^[a-z][a-zA-Z0-9]{0,47}$/.test(operation));
    const first = sourceJSON({ operation, input: sourceObject(input) }, messageLimit);
    const allowPost = options?.allowPost === true;
    const retain = options?.retain !== false;
    return sourceTask([this.lifetime.signal, this.runtime.signal, signal], 15_000, task => {
      this.waiting++;
      const call = this.tail.then(() => this.run(first, task, allowPost, retain));
      // Count cancelled queue entries until they actually drain, too.
      const done = () => { this.waiting--; };
      this.tail = call.then(done, done);
      return call;
    });
  }

  private async run(first: string, signal: AbortSignal, allowPost: boolean, retain: boolean) {
    sourceActive(signal);
    signal.addEventListener("abort", this.close, { once: true });
    try {
      const id = await this.open(signal);
      const { operation, input } = JSON.parse(first);
      let message = first;
      for (let round = 0; ; round++) {
        sourceActive(signal);
        const text = await this.vm.call(id, message);
        sourceActive(signal);
        const step = sourceObject(JSON.parse(text), ["result", "request", "storage", "state"]);
        sourceJSON(step, messageLimit);
        if (Object.hasOwn(step, "result")) {
          check(Object.keys(step).length === 1);
          const result = sourceObject(step.result);
          if (retain) this.retained = true;
          return result;
        }
        check(round < 8 && Object.hasOwn(step, "request") !== Object.hasOwn(step, "storage"));
        const state = step.state === undefined ? undefined : sourceObject(step.state);
        let reply: Data;
        if (step.request !== undefined) {
          const request = step.request as SourceRequest;
          reply = await this.runtime.request(request, signal, { allowPost });
          if (request.method === "POST") allowPost = false;
        } else reply = await storage(this.runtime, step.storage, signal);
        sourceActive(signal);
        message = sourceJSON({ operation, input, state, reply }, messageLimit);
      }
    } catch {
      // A failed or interrupted operation may have changed closure state.
      this.close();
      throw failed();
    } finally {
      signal.removeEventListener("abort", this.close);
      if (!retain) this.close();
    }
  }

  dispose() {
    this.lifetime.abort();
    this.close();
  }
}
