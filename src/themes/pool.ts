import { signal } from "nsh";
import { ThemeVm, type ThemeVmModule } from "toneply-native";
import type { Input, Screen, Theme } from "../../templates/theme/sdk";
import type { ThemeManifest } from "./catalog";
import type { ThemeFiles } from "./files";
import { stock } from "./stock.js";

// An instance belongs to one theme revision. Each mounted slot keeps a lease.
// Only one request is ever in flight per VM, even for a split shell + mini.
export class Instance {
  readonly state = signal<Record<string, string | number | boolean>>({});
  readonly libraryOffset = signal(0);
  readonly queueOffset = signal(0);
  readonly local?: Theme;
  private handle?: string;
  private tail: Promise<void> = Promise.resolve();
  private waiting = 0;
  private closed = false;
  users = 0;
  constructor(
    readonly manifest: ThemeManifest,
    private files: Pick<ThemeFiles, "read">,
    private vm: ThemeVmModule
  ) {
    this.local = stock.find((x) => x.manifest === manifest)?.theme;
  }
  private async get() {
    if (this.closed) throw Error("Closed theme");
    if (this.handle) return this.handle;
    const pack = await this.files.read(this.manifest.id);
    if (this.closed || JSON.stringify(pack.manifest) !== JSON.stringify(this.manifest))
      throw Error("Theme changed while opening");
    const id = await this.vm.open(pack.source);
    if (this.closed) {
      this.vm.close(id);
      throw Error("Closed theme");
    }
    this.handle = id;
    return id;
  }
  call(screen: Screen, event?: Input): Promise<unknown> {
    if (this.closed || this.waiting >= 20) return Promise.reject(Error("Theme busy"));
    this.waiting++;
    const next = this.tail.then(async () => {
      const id = await this.get();
      if (this.closed) throw Error("Closed theme");
      const body = await this.vm.call(id, JSON.stringify({ screen, event }));
      return JSON.parse(body) as unknown;
    });
    const done = () => {
      this.waiting--;
    };
    this.tail = next.then(done, done);
    return next;
  }
  dispose() {
    this.closed = true;
    if (this.handle) this.vm.close(this.handle);
    this.handle = undefined;
  }
}

export class ThemePool {
  private readonly items = new Map<string, Instance>();
  constructor(
    private files: Pick<ThemeFiles, "read">,
    private vm: ThemeVmModule = ThemeVm
  ) {}
  acquire(theme: ThemeManifest) {
    const key = theme.id + "@" + theme.version;
    let item = this.items.get(key);
    if (!item) {
      item = new Instance(theme, this.files, this.vm);
      this.items.set(key, item);
    }
    const instance = item;
    instance.users++;
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      if (--instance.users) return;
      // Swap siblings in one NSH update without restarting a shared VM.
      queueMicrotask(() => {
        if (!instance.users && this.items.get(key) === instance) {
          this.items.delete(key);
          instance.dispose();
        }
      });
    };
    return { instance, release };
  }
  invalidate(id: string, keepVersion?: string) {
    for (const [key, item] of this.items) {
      if (item.manifest.id === id && item.manifest.version !== keepVersion) {
        item.dispose();
        this.items.delete(key);
      }
    }
  }
  clear() {
    for (const item of this.items.values()) item.dispose();
    this.items.clear();
  }
}
