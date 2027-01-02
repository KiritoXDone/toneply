// Toneply music extension contract, NSH API 1.0. All imports are type-only.
// The host owns navigation, transport, files and persistence. Extensions keep
// their account credentials and transient media URLs out of the library.
import type { JSX } from "nsh";
import type { CollectionKind, CollectionRef, Track } from "./media";
import type { Stream, StreamResolver } from "./audioSource";
import type { LyricDocument } from "./lyrics";

export type Link = { kind: CollectionKind | "song"; id: number };
export type AccountStatus = "disconnected" | "connecting" | "guest" | "member";
export interface Catalog {
  suggest?(keyword: string, signal: AbortSignal): Promise<string[]>;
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

export type SearchRows<T> = T[] | SourcePageRows<T>;
export type SourceCatalog = Partial<Omit<Catalog, "searchSongs" | "searchCollections">> & {
  searchSongs?(...args: Parameters<Catalog["searchSongs"]>): Promise<SearchRows<Track>>;
  searchCollections?(...args: Parameters<Catalog["searchCollections"]>): Promise<SearchRows<CollectionRef>>;
};

export interface SourceAccount {
  status(): AccountStatus;
  connected(): boolean;
  disconnect(): void;
  cancelScan?(): void;
  search?(keyword: string, offset: number, limit: number, signal: AbortSignal): Promise<SearchRows<Track>>;
}

export interface SettingsKit {
  c(): { ink: string; text: string; dim: string; accent: string; rule: string };
  row: { readonly flexDirection: "row"; readonly alignItems: "center" };
  Pill(props: { id?: string; text: string; font?: number; height?: number;
    primary?: boolean; disabled?: boolean; onPress: () => void }): JSX.Element;
  Option(props: { text: string; children: JSX.Element; last?: boolean; detail?: string }): JSX.Element;
}

// Source API 1.0, internal "sources" runtime. Presence means implemented;
// availability is decided separately from account status and user grants.
export type SourcePage = { id: string; title: string };
export type SourceSection = { title: string; tracks?: Track[]; lists?: CollectionRef[] };
export type SourceHome = { title: string; sections: SourceSection[] };
export type SourceProfile = { name: string; bio?: string; membership?: string };
export type CloudList = { id: string; title: string; count: number; owned: boolean; fixed?: boolean };
export type Show = SourcePage & { subtitle?: string; subscribed?: boolean };
export type SourceComment = { id: string; author: string; text: string; likes: number; liked: boolean };
export type RemoteDevice = { id: string; name: string; active: boolean };
export type RemoteState = { title: string; playing: boolean; position: number; duration: number; volume: number };
export type Quality = { id: string; label: string; lossless?: boolean };
export type SourceOption = { id: string; title: string; choices: readonly SourcePage[]; initial: string };
export type SourceRule = { host: string; pathPrefix: string; methods: readonly ("GET" | "POST")[] };
export type SourcePermissions = { network?: readonly SourceRule[]; storage?: boolean };
export type SourceLocales = Readonly<Record<string, Readonly<Record<string, string>>>>;
export type SourcePageRows<T> = { rows: T[]; more?: boolean; nextOffset?: number };
type Empty = Record<never, never>;
type Offset = { offset: number };
type ID = { id: string };
type Toggle = ID & { on: boolean };
type Done = void;
type Keyed = { trackId: string };

// Methods use seconds, full source-qualified track IDs and opaque cloud IDs.
// Setting a boolean is idempotent. A plugin never asks the app to guess a
// recording from its title or to silently mirror a local library edit.
export type SourceIO = {
  home: [{ page?: string }, SourceHome];
  profile: [Empty, SourceProfile | null];
  signIn: [Empty, SourceProfile];
  signOut: [Empty, Done];
  settings: [Empty, Record<string, string>];
  setSetting: [{ key: string; value: string }, Done];
  playlists: [Offset, SourcePageRows<CloudList>];
  playlist: [ID & Offset, SourcePageRows<Track>];
  createPlaylist: [{ title: string }, CloudList];
  renamePlaylist: [ID & { title: string }, Done];
  deletePlaylist: [ID, Done];
  addToPlaylist: [ID & Keyed, Done];
  removeFromPlaylist: [ID & Keyed & { index: number }, Done];
  movePlaylistTrack: [ID & Keyed & { from: number; to: number }, Done];
  liked: [Offset, SourcePageRows<Track>];
  recent: [Offset, SourcePageRows<Track>];
  played: [Keyed, Done];
  like: [Toggle, Done];
  saveAlbum: [Toggle, Done];
  followArtist: [Toggle, Done];
  savePlaylist: [Toggle, Done];
  savedAlbums: [Offset, SourcePageRows<CollectionRef>];
  fm: [Empty, Track[]];
  stations: [Offset, SourcePageRows<Show>];
  stationNext: [ID, Track[]];
  shows: [Offset & { query?: string }, SourcePageRows<Show>];
  show: [ID & Offset, SourcePageRows<Track>];
  subscribeShow: [Toggle, Done];
  likeEpisode: [Toggle, Done];
  comments: [Keyed & Offset, SourcePageRows<SourceComment>];
  postComment: [Keyed & { text: string }, SourceComment];
  likeComment: [Keyed & Toggle, Done];
  devices: [Empty, RemoteDevice[]];
  remoteState: [Empty, RemoteState | null];
  remoteUse: [{ deviceId: string }, Done];
  remotePlay: [Keyed & { position: number }, Done];
  remotePause: [Empty, Done];
  remoteResume: [Empty, Done];
  remoteSeek: [{ position: number }, Done];
  remoteVolume: [{ volume: number }, Done];
};
export type SourceOperation = keyof SourceIO;
export type SourceActions = {
  [K in SourceOperation]?: (input: SourceIO[K][0], signal: AbortSignal) => Promise<SourceIO[K][1]>;
};
export type MediaQuery = Pick<Track, "title" | "artist" | "album" | "duration"> & { id?: string };
export interface MusicSource {
  readonly runtime: "sources";
  /** Lowercase package suffix. Use key:123 or key-open:opaque as the stable song ID. */
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly categories?: readonly string[];
  readonly catalog?: SourceCatalog;
  readonly account?: SourceAccount;
  readonly pages?: readonly SourcePage[];
  readonly options?: readonly SourceOption[];
  readonly locales?: SourceLocales;
  readonly permissions?: SourcePermissions;
  readonly actions?: SourceActions;
  readonly requiresAccount?: readonly (SourceOperation | "stream" | "lyrics" | "cover")[];
  readonly qualities?: readonly Quality[];
  readonly shareHosts?: readonly string[];
  readonly resolve?: StreamResolver;
  /** Optional cross-source stream matcher for host-managed fallback resolution. */
  findStream?(query: MediaQuery, signal: AbortSignal, quality?: string): Promise<Stream | undefined>;
  /** For tracks owned by this source. Independent lookups use an explicit user action. */
  lyrics?(track: Track, signal: AbortSignal): Promise<LyricDocument | undefined>;
  findLyrics?(query: MediaQuery, signal: AbortSignal): Promise<LyricDocument | undefined>;
  findCover?(query: MediaQuery, signal: AbortSignal): Promise<string | undefined>;
  /** Release metadata, timers and request state on disable. Must be idempotent. */
  deactivate?(): void;
  /** Optional CDN resize URL. The host validates origin and removes credentials. */
  artwork?(src: string, pixels: number): string;
  url?(kind: Link["kind"], id: number): string | undefined;
  settings?(kit: SettingsKit): JSX.Element;
}

export interface SourceServices {
  get(name: string): Promise<unknown>;
  set(name: string, value: unknown): Promise<void>;
  remove(name: string): Promise<void>;
  request(request: { url: string; responseType?: "json" | "text" | "base64" }, signal?: AbortSignal):
    Promise<{ status: number; data: unknown }>;
}

export interface SourceHost {
  readonly runtime: "sources";
  register(source: MusicSource): () => void;
  online(key: string): boolean;
  settingsOpen(key: string): boolean;
  changed(key: string, expired?: boolean): void;
  services(key: string): SourceServices;
}

export type ActivateSource = (api: SourceHost) => () => void;
