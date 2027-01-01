import type { Track } from "./media";

const unicode = /[^\x00-\x7f]/;
function fold(value: string) {
  return (unicode.test(value) ? value.normalize("NFKC") : value).toLowerCase();
}

export const largeLibrary = 2000;
// Yield even when using a simulated clock. The time budget normally
// breaks a cold scan up well before reaching this number of rows.
const batchSize = 128, maxBatches = 32, budgetMs = 5;

/** Owned by the mounted local list. A track enriched with tags is a new
 * object, so only its own search key is rebuilt. No file paths are indexed. */
export class LocalSearch {
  private keys?: WeakMap<Track, string>;
  private previous?: { input: Track[]; query: string; matches: Track[] };
  private generation = 0;

  reset() {
    this.generation++;
    this.keys = undefined;
    this.previous = undefined;
  }

  /** Return a resumable scan. A newer query supersedes an unfinished one,
   * but can reuse all its completed keys. Results are published as a unit. */
  start(tracks: Track[], query: string): (sliced?: boolean) => Track[] | undefined | null {
    const text = fold(query).trim();
    if (!text) {
      this.reset();
      const generation = this.generation;
      return () => generation === this.generation ? tracks : null;
    }
    const generation = ++this.generation;
    const previous = this.previous;
    const narrower = previous && previous.input === tracks && text.startsWith(previous.query);
    const input = narrower ? previous.matches : tracks;
    if (narrower && previous.query === text) return () => generation === this.generation ? input : null;
    const keys = this.keys ??= new WeakMap<Track, string>();
    const terms = text.split(/\s+/);
    const matches: Track[] = [];
    let i = 0;
    return (sliced = true) => {
      if (generation !== this.generation) return null;
      const bounded = sliced && input.length > largeLibrary;
      const until = bounded ? performance.now() + budgetMs : Infinity;
      for (let batch = 1; i < input.length; batch++) {
        const stop = bounded ? Math.min(input.length, i + batchSize) : input.length;
        for (; i < stop; i++) {
          const track = input[i];
          let key = keys.get(track);
          if (key === undefined) {
            key = fold(track.title + "\n" + track.artist + "\n" + track.album);
            keys.set(track, key);
          }
          let j = 0;
          while (j < terms.length && key.includes(terms[j])) j++;
          if (j === terms.length) matches.push(track);
        }
        if (i < input.length && (batch >= maxBatches || performance.now() >= until)) return;
      }
      this.previous = { input: tracks, query: text, matches };
      return matches;
    };
  }

  filter(tracks: Track[], query: string): Track[] {
    return this.start(tracks, query)(false)!;
  }
}
