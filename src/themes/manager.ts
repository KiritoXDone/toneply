import { batch, computed, signal, Storage } from "nsh";
import { FileDialog } from "nsh/desktop";
import { writeFile } from "fs/promises";
import { ArtworkCache } from "toneply-native";
import type { Toneply } from "../store";
import type { Input } from "../../templates/theme/sdk";
import { fetchThemes, themeUpdate, type ThemeListing, type ThemeManifest, type ThemePackage } from "./catalog";
import { ThemeFiles, readMixFile, readThemeFile } from "./files";
import { stock } from "./stock.js";
import {
  areas,
  available,
  choicesFor,
  freshMix,
  importMix,
  isHex,
  readCollection,
  share,
  type Area,
  type Mix,
  type SavedMix,
} from "./mix";
import { ThemePool } from "./pool";
import type { AudioFrame } from "./visualizer";
import type { HeaderTone } from "./caption";

type Tab = "appearance" | "regions" | "mixes" | "store";
type Confirmation = { title: string; detail: string; label: string; approve(): void };
const key = "toneply.themes.v1";
const bundled = stock.map((item) => item.manifest);
const external = (id: string) => !bundled.some((m) => m.id === id);
const format = "toneply.wardrobe.v1";
const affected = (mix: Mix, id: string) => mix.base === id || Object.values(mix.regions).includes(id);
const startupRisk = (mix: Mix) => [mix.base, ...Object.values(mix.regions)].some(external);
const safety = "出现问题时可从系统菜单恢复「落针」。";

// Playback, queue and platform window state never enter the saved wardrobe.
// A preview is an in-memory override, separate from both the editor and disk.
export class ThemeManager {
  readonly current = signal<Mix>(freshMix());
  readonly preview = signal<Mix | undefined>();
  readonly draft = signal<Mix>(freshMix());
  readonly active = computed(() => this.preview() ?? this.current());
  readonly panel = signal(false);
  readonly page = signal<string | undefined>();
  readonly tab = signal<Tab>("appearance");
  readonly saved = signal<SavedMix[]>([]);
  readonly installed = signal<ThemeManifest[]>(bundled);
  readonly listings = signal<ThemeListing[] | undefined>();
  readonly status = signal("");
  readonly broken = signal<string[]>([]);
  readonly prompt = signal<Confirmation | undefined>();
  readonly busy = signal(false);
  readonly pool: ThemePool;
  readonly shortcuts = new Map<string, Set<(input: Input) => void>>();
  readonly headers = {
    shell: signal<() => HeaderTone | undefined>(),
    player: signal<() => HeaderTone | undefined>(),
  };
  // The host retains all native hit targets. Themes contribute color only.
  captionOverride(dark: boolean) {
    if (this.panel() || this.host.settings() || this.host.pluginPrompt() || this.host.sources.visible() || this.customCaption()) return;
    const shell = this.headers.shell()?.();
    const tone = shell === "player" ? this.headers.player()?.() : shell;
    if (!tone || tone === "player" || tone === "stage" || tone === (dark ? "dark" : "light")) return;
    return tone;
  }
  customCaption() {
    return (
      !this.panel() &&
      !this.host.settings() &&
      !this.host.pluginPrompt() &&
      !this.host.sources.visible() &&
      this.host.immersive() &&
      this.headers.shell()?.() === "player" &&
      this.headers.player()?.() === "stage"
    );
  }
  readonly lyricConsumers = signal(0);
  readonly audioConsumers = signal(0);
  readonly audio = signal<AudioFrame | undefined>();
  private last?: {
    immersive: boolean;
    restorePage(): void;
    queue: boolean;
    mini: boolean;
    desktop: boolean;
    page?: string;
  };
  private focus?: Area;
  private loading?: Promise<void>;
  private generation = 0;
  private disposed = false;
  private guard?: number;
  private starting = false;
  private pending = Promise.resolve();
  private download?: AbortController;
  private loaded = false;
  private operation = 0;

  constructor(
    private host: Toneply,
    readonly files = new ThemeFiles(),
    private storage: Pick<typeof Storage, "getItem" | "setItem"> = Storage
  ) {
    this.pool = new ThemePool(files);
  }

  async start() {
    const version = this.generation;
    try {
      const raw = await this.storage.getItem(key);
      if (!raw || this.disposed || version !== this.generation) return;
      const { current, saved, starting } = readCollection(raw);
      this.saved.set(saved);
      if (starting) {
        this.host.notify("上次主题启动未完成，已恢复「落针」。", 6000);
        return this.persist();
      }
      if (startupRisk(current)) await this.load();
      if (this.disposed || version !== this.generation) return;
      const checked = available(current, this.installed());
      if (checked.missing.length) this.host.notify("有主题未安装，相关区域暂用「落针」。", 4500);
      // Write the guard before mounting third-party code for the first frame.
      if (startupRisk(checked.mix)) {
        this.starting = true;
        await this.storage.setItem(key, JSON.stringify({ format, current, saved, starting: true }));
        if (version !== this.generation || this.disposed) return;
      }
      this.current.set(checked.mix);
    } catch {
      if (!this.disposed) this.host.notify("无法读取主题设置，本次使用「落针」。", 4500);
    }
  }
  rendered() {
    if (this.starting && !this.guard && !this.disposed) {
      this.guard = setTimeout(() => {
        this.guard = undefined;
        this.persist();
      }, 2000);
    }
  }
  private persist() {
    this.starting = false;
    clearTimeout(this.guard);
    this.guard = undefined;
    const value = JSON.stringify({ format, current: this.current(), saved: this.saved(), starting: false });
    this.pending = this.pending
      .then(() => this.storage.setItem(key, value))
      .catch(() => {
        if (!this.disposed) this.notice("主题未能保存，请检查磁盘空间。");
      });
    return this.pending;
  }
  flush() {
    return this.starting ? this.persist() : this.pending;
  }
  private notice(message: string) {
    if (this.panel()) this.status.set(message);
    else this.host.notify(message, 4500);
  }
  private load() {
    if (this.loaded) return Promise.resolve();
    if (!this.loading)
      this.loading = this.files
        .listManifests()
        .then((entries) => {
          if (this.disposed) return;
          this.loaded = true;
          this.installed.set([...bundled, ...entries]);
          this.broken.set([...this.files.failed]);
        })
        .finally(() => {
          this.loading = undefined;
        });
    return this.loading;
  }
  private async reload() {
    await this.loading;
    this.loaded = false;
    await this.load();
  }
  show(tab: Tab = "appearance") {
    if (this.host.pluginPrompt() || this.host.sources.visible() || this.disposed) return;
    if (!this.panel()) {
      this.host.prepareThemeStudio();
      this.draft.set(this.active());
      this.focus = undefined;
      this.status.set("");
      this.panel.set(true);
    }
    this.tab.set(tab);
    void this.load().catch(() => this.status.set("无法读取本机主题，仍可使用内置主题。"));
    if (tab === "store" && !this.listings() && this.host.prefs().online) void this.refresh();
    else if (tab !== "store") this.offline();
  }
  close() {
    if (this.prompt()) return this.dismiss();
    this.offline();
    this.panel.set(false);
    this.status.set("");
    if (!this.preview()) this.draft.set(this.current());
  }
  select(id: string) {
    const theme = this.installed().find((m) => m.id === id);
    if (!theme) return;
    const previous = this.draft();
    if (theme.slots.includes("shell")) {
      this.focus = undefined;
      this.patch({ base: id, regions: {}, options: previous.options });
      return;
    }
    const regions = { ...previous.regions };
    const slots = areas.filter((area) => theme.slots.includes(area));
    this.focus = slots[0];
    for (const slot of slots) regions[slot] = id;
    this.patch({ regions });
  }
  unfollow(id: string) {
    const regions = { ...this.draft().regions };
    for (const slot of areas) if (regions[slot] === id) delete regions[slot];
    this.focus = undefined;
    this.patch({ regions });
  }
  patch(patch: Partial<Mix>) {
    if (patch.accent && !isHex(patch.accent)) return;
    this.draft.update((mix) => ({ ...mix, ...patch }));
    this.status.set("");
  }
  region(area: Area, id?: string) {
    if (id && !this.installed().some((theme) => theme.id === id && theme.slots.includes(area))) return;
    const regions = { ...this.draft().regions };
    if (id) regions[area] = id;
    else delete regions[area];
    this.focus = area;
    this.patch({ regions });
  }
  option(id: string, key: string, value: string, live = false) {
    const theme = this.installed().find((m) => m.id === id);
    if (!theme?.options?.some((o) => o.key === key && o.choices.some((item) => item.value === value))) return;
    const mix = live ? this.active() : this.draft();
    const options = { ...mix.options, [id]: { ...choicesFor(mix, theme), [key]: value } };
    if (!live) this.patch({ options });
    else if (this.preview()) this.preview.set({ ...mix, options });
    else {
      this.current.set({ ...mix, options });
      void this.persist();
    }
  }
  private transition() {
    this.generation++;
    this.host.cancelDrag?.();
    this.host.cancelSpace();
    this.host.wake();
    queueMicrotask(() => {
      if (!this.disposed) ArtworkCache.releaseUnused();
    });
  }
  savedStage() {
    return this.last?.immersive ?? this.host.immersive();
  }
  tryOn() {
    if (this.prompt() || this.busy()) return;
    const app = this.host;
    this.last ??= {
      immersive: app.immersive(),
      restorePage: app.browse.bookmark(),
      queue: app.queueOpen(),
      mini: app.mini(),
      desktop: app.desktop(),
      page: this.page(),
    };
    const value = available(this.draft(), this.installed()).mix;
    batch(() => {
      this.transition();
      this.page.set(undefined);
      this.preview.set(value);
      this.close();
      if (this.focus === "home") this.look("home");
      if (this.focus === "library") app.go({ page: "local" });
      if (this.focus === "player" || this.focus === "lyrics") this.look("player");
      if (this.focus === "playerBar") app.toggleStage(false);
      if (this.focus === "queue") app.queueOpen.set(true);
      if (this.focus === "desktopLyrics") app.desktop.set(true);
      if (this.focus === "mini") app.openMini();
    });
  }
  look(page: "home" | "player") {
    if (page === "home") this.host.go({ page });
    else this.host.toggleStage(true);
  }
  edit() {
    this.show(this.tab() === "store" ? "appearance" : this.tab());
  }
  cancel() {
    const app = this.host,
      last = this.last;
    this.last = undefined;
    batch(() => {
      this.transition();
      this.dismiss();
      this.preview.set(undefined);
      this.close();
      if (last) {
        if (last.mini !== app.mini()) last.mini ? app.openMini() : app.openMain();
        last.restorePage();
        this.page.set(last.page);
        app.immersive.set(last.immersive && !!app.player.track());
        app.queueOpen.set(last.queue);
        app.desktop.set(last.desktop);
      }
    });
  }
  apply() {
    if (this.prompt() || this.busy()) return;
    const value = this.panel() ? this.draft() : this.active();
    const checked = available(value, this.installed());
    this.last = undefined;
    batch(() => {
      this.transition();
      if (!this.preview() || this.panel()) this.page.set(undefined);
      this.current.set(checked.mix);
      this.preview.set(undefined);
      this.close();
    });
    void this.persist();
    this.host.saveSoon();
    this.notice(checked.missing.length ? "缺失区域已恢复「落针」。" : "已应用主题搭配");
  }
  reset() {
    if (this.disposed) return;
    batch(() => {
      this.current.set(freshMix());
      this.cancel();
      this.page.set(undefined);
      if (this.host.mini() || !this.host.main()) this.host.openMain();
    });
    void this.persist();
    this.notice("已恢复「落针」");
  }
  failed(id: string, slot: Area | "settings") {
    if (id === "needle" || this.disposed) return;
    const m = this.installed().find((m) => m.id === id);
    this.pool.invalidate(id);
    this.page.set(undefined);
    const restore = (mix: Mix) =>
      available(
        mix,
        this.installed().filter((theme) => theme.id !== id)
      ).mix;
    batch(() => {
      if (affected(this.current(), id)) {
        this.current.set(restore(this.current()));
        void this.persist();
      }
      if (this.preview() && affected(this.preview()!, id)) this.preview.set(restore(this.preview()!));
      if (affected(this.draft(), id)) this.draft.set(restore(this.draft()));
      if (this.files.failed.includes(id)) this.broken.set([...this.files.failed]);
    });
    this.notice(
      "「" + (m?.name ?? id) + "」" + (slot === "settings" ? "设置预览" : "界面") + "异常，已回退到「落针」。"
    );
  }
  save(name: string) {
    const label = name.trim().slice(0, 40);
    if (!label) return this.notice("请给这套搭配取个名字。");
    const others = this.saved().filter((item) => item.name !== label);
    if (others.length >= 8) return this.notice("最多保存 8 套搭配，请先移除一套。");
    const mix = this.draft();
    const commit = () => {
      this.saved.set([{ name: label, mix }, ...others]);
      void this.persist();
      this.status.set("已保存「" + label + "」");
    };
    if (others.length === this.saved().length) commit();
    else this.ask("替换「" + label + "」？", "原来的同名搭配将被替换。", "替换", commit);
  }
  rename(index: number, name: string) {
    const label = name.trim().slice(0, 40),
      item = this.saved()[index];
    if (!item || !label) return this.notice("请给搭配取个名字。");
    if (this.saved().some((m) => m !== item && m.name === label)) return this.notice("这个名字已被使用。");
    this.saved.update((saved) => saved.map((m) => (m === item ? { name: label, mix: item.mix } : m)));
    void this.persist();
  }
  forget(index: number) {
    const item = this.saved()[index];
    if (!item) return;
    this.ask("删除「" + item.name + "」？", "不会卸载主题，也不会影响正在使用的界面。", "删除", () => {
      this.saved.update((all) => all.filter((entry) => item !== entry));
      void this.persist();
    });
  }
  recall(index: number) {
    const item = this.saved()[index];
    if (item) this.useMix(available(item.mix, this.installed()));
  }
  private useMix(data: { mix: Mix; missing: string[]; changed?: string[] }) {
    const apply = () => {
      this.draft.set(data.mix);
      this.focus = undefined;
      this.tab.set("appearance");
      this.status.set(
        data.changed?.length ? "使用本机版本预览 " + data.changed.join("、") : "搭配已载入，预览后再应用。"
      );
    };
    if (!data.missing.length) return apply();
    this.ask(
      "缺少主题",
      data.missing.join("、") + " 未安装或不提供所选区域。可先去在线主题安装，或使用「落针」补齐。",
      "用落针补齐",
      apply
    );
  }
  private ask(title: string, detail: string, label: string, action: () => void) {
    if (!this.panel() || this.disposed || this.prompt()) return;
    const approve = () => {
      if (!this.panel() || this.prompt()?.approve !== approve || this.disposed) return;
      this.dismiss();
      action();
    };
    this.prompt.set({ title, detail, label, approve });
  }
  dismiss() {
    this.prompt.set(undefined);
  }
  private async perform(fn: (current: () => boolean) => Promise<void>, error: string) {
    if (this.busy() || this.disposed) return;
    const id = ++this.operation,
      current = () => id === this.operation && !this.disposed;
    this.busy.set(true);
    this.status.set("");
    try {
      await fn(current);
    } catch {
      if (current()) this.notice(error);
    } finally {
      if (current()) {
        this.busy.set(false);
        this.download = undefined;
      }
    }
  }
  offline() {
    if (!this.download) return;
    this.operation++;
    this.download.abort();
    this.download = undefined;
    this.busy.set(false);
  }
  refresh() {
    if (!this.host.prefs().online || !this.panel()) return;
    return this.perform(async (current) => {
      const ctl = (this.download = new AbortController());
      const listings = await fetchThemes(ctl.signal);
      if (current() && this.host.prefs().online) this.listings.set(listings);
    }, "无法验证在线主题目录，请检查网络后重试。");
  }
  install(listing: ThemeListing) {
    if (this.busy() || !this.listings()?.includes(listing) || !this.host.prefs().online) return;
    this.confirmInstall(listing.manifest, undefined, listing);
  }
  private confirmInstall(m: ThemeManifest, pack?: ThemePackage, listing?: ThemeListing) {
    const existing = this.installed().find((t) => t.id === m.id);
    const action = themeUpdate(m, existing);
    if (action === "newer" || action === "current") return this.notice("已安装相同或更高版本。");
    const verb = existing ? "更新" : "安装";
    const from = listing ? "已验证官方目录" : "本机文件，作者信息未经认证";
    const sources = m.slots.some(slot => slot !== "settings" && m.subscriptions?.[slot]?.includes("sources"));
    const detail =
      from +
      " · " +
      m.author +
      " · " +
      m.version +
      "。主题可读取当前曲目信息和声明的数据，不能直接访问文件和网络。" +
      (sources ? "此主题还可查看来源名称、标识、启用状态、功能和当前音质，无法读取账号或播放地址。" : "") +
      safety;
    this.ask(verb + "「" + m.name + "」？", detail, verb, () => {
      if (listing && !this.host.prefs().online) return this.notice("已关闭联网。");
      void this.perform(
        async (current) => {
          const pkg = pack ?? (await listing!.download((this.download = new AbortController()).signal));
          if (!current() || (listing && !this.host.prefs().online)) return;
          this.download = undefined;
          await this.files.install(pkg);
          if (!current()) return;
          await this.reload();
          if (current()) {
            this.pool.invalidate(m.id, m.version);
            if (this.panel()) {
              if (!existing) this.select(m.id);
              this.tab.set("appearance");
            }
            this.notice("已" + verb + "「" + m.name + "」" + (!existing ? "，可预览后再应用。" : "。"));
          }
        },
        "无法" + verb + "主题，请检查版本、文件和剩余空间。"
      );
    });
  }
  remove(id: string) {
    if (!external(id) || this.busy()) return;
    const label = this.installed().find((t) => t.id === id)?.name ?? id;
    this.ask("移除「" + label + "」？", "使用它的区域将恢复「落针」，已存搭配会保留。", "移除", () => {
      void this.perform(async (current) => {
        await this.files.remove(id);
        if (!current()) return;
        await this.reload();
        if (!current()) return;
        this.pool.invalidate(id);
        batch(() => {
          this.page.set(undefined);
          if (affected(this.current(), id)) this.current.set(available(this.current(), this.installed()).mix);
          if (this.preview()) this.preview.set(available(this.preview()!, this.installed()).mix);
          this.draft.set(available(this.draft(), this.installed()).mix);
        });
        void this.persist();
        this.notice("已移除「" + label + "」");
      }, "主题未能移除，请稍后重试。");
    });
  }
  importPackage(path?: string) {
    return this.perform(async (current) => {
      const file =
        path ??
        (await FileDialog.openFile({
          title: "安装主题",
          filters: [{ name: "Toneply 主题", extensions: ["toneplytheme"] }],
        }));
      if (!file || !current()) return;
      const pack = await readThemeFile(file);
      await this.load();
      if (current()) this.confirmInstall(pack.manifest, pack);
    }, "无法读取主题文件，请检查格式、大小及 SDK 版本。");
  }
  importMix(path?: string) {
    return this.perform(async (current) => {
      const file =
        path ??
        (await FileDialog.openFile({
          title: "导入搭配",
          filters: [{ name: "外观搭配", extensions: ["toneplymix"] }],
        }));
      if (!file || !current()) return;
      const raw = await readMixFile(file);
      await this.load();
      if (current() && this.panel()) this.useMix(importMix(raw, this.installed()));
    }, "无法读取搭配文件，请检查文件内容。");
  }
  exportMix() {
    return this.perform(async (current) => {
      const data = share(this.draft(), this.installed());
      const file = await FileDialog.saveFile({
        title: "导出搭配",
        fileName: "我的搭配.toneplymix",
        filters: [{ name: "外观搭配", extensions: ["toneplymix"] }],
      });
      if (file && current()) {
        if (!file.toLowerCase().endsWith(".toneplymix")) throw Error("extension");
        await writeFile(file, data);
        if (current()) this.notice("已导出搭配，未包含主题代码。");
      }
    }, "导出失败，请确认扩展名为 .toneplymix 且可以写入。");
  }
  dispose() {
    this.disposed = true;
    this.operation++;
    this.offline();
    clearTimeout(this.guard);
    this.pool.clear();
    this.shortcuts.clear();
  }
}
