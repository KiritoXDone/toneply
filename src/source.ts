// Toneply music extension contract, NSH API 1.0. All imports are type-only.
// The host owns navigation, transport, files and persistence. Extensions keep
// their account credentials and transient media URLs out of the library.
import type { JSX } from "nsh";
import type { CollectionKind, CollectionRef, Track } from "./media";
import type { StreamResolver } from "./audioSource";
import type { LyricDocument } from "./lyrics";

export type Link = { kind: CollectionKind | "song"; id: number };
export type AccountStatus = "disconnected" | "connecting" | "guest" | "member";
export interface Catalog {
  charts(signal: AbortSignal): Promise<CollectionRef[]>;
  recommendations(limit: number, category: string | undefined, signal: AbortSignal): Promise<CollectionRef[]>;
  songs(list: CollectionRef, signal: AbortSignal, details?: (list: CollectionRef) => void): Promise<Track[]>;
  searchSongs(keyword: string, offset: number, limit: number, signal: AbortSignal,
    partial?: (rows: Track[]) => void): Promise<Track[]>;
  searchCollections(keyword: string, kind: CollectionKind, offset: number, limit: number,
    signal: AbortSignal): Promise<CollectionRef[]>;
  resolveShare(value: string, signal: AbortSignal): Promise<Link | undefined>;
  song(id: number, signal: AbortSignal): Promise<Track>;
  highlight?(lists: CollectionRef[]): CollectionRef | undefined;
  /** Return only curated local messages, never server or exception text. */
  describe?(error: unknown): string | undefined;
}

export interface SourceAccount {
  status(): AccountStatus;
  connected(): boolean;
  disconnect(): void;
  cancelScan?(): void;
  search?(keyword: string, offset: number, limit: number, signal: AbortSignal): Promise<Track[]>;
  resolve: StreamResolver;
  lyrics?(track: Track, signal: AbortSignal): Promise<LyricDocument | undefined>;
}

export interface SettingsKit {
  c(): { ink: string; text: string; dim: string; accent: string; rule: string };
  row: { readonly flexDirection: "row"; readonly alignItems: "center" };
  Pill(props: { id?: string; text: string; font?: number; height?: number;
    primary?: boolean; disabled?: boolean; onPress: () => void }): JSX.Element;
  Option(props: { text: string; children: JSX.Element; last?: boolean; detail?: string }): JSX.Element;
}

export interface MusicSource {
  /** Lowercase package suffix. Use key:123 or key-open:opaque as the stable song ID. */
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly categories?: readonly string[];
  readonly catalog: Catalog;
  readonly account?: SourceAccount;
  readonly playback?: "native" | "catalog";
  readonly externalLinks?: boolean;
  /** Release metadata, timers and request state on disable or switch. Must be idempotent. */
  deactivate?(): void;
  /** Optional CDN resize URL. The host validates origin and removes credentials. */
  artwork?(src: string, pixels: number): string;
  url?(kind: Link["kind"], id: number): string | undefined;
  settings?(kit: SettingsKit): JSX.Element;
}

export interface SourceHost {
  register(source: MusicSource): () => void;
  online(key: string): boolean;
  settingsOpen(key: string): boolean;
  changed(key: string, expired?: boolean): void;
}

export type ActivateSource = (api: SourceHost) => () => void;
