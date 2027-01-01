/** Absolute media times in seconds. Ends, where known, are exclusive. */
export type LyricWord = { start: number; end?: number; text: string };
export type LyricLine = LyricWord & { translation?: string; words: LyricWord[] };

const MAX_BYTES = 1_048_576;
const MAX_LINES = 2_000;
const MAX_STAMPS = 5_000; // Bound the expansion of repeated line timestamps.
const MAX_TEXT = 450;

export class LyricDocument {
  readonly lines: LyricLine[];

  /** Timed LRC, enhanced LRC or YRC. Each document has its own offset. */
  constructor(lrc: string | Pick<LyricDocument, "lines">, translation?: string) {
    this.lines = typeof lrc === "string" ? parse(lrc) : copyLines(lrc);
    if (this.lines.length && translation) attachTranslations(this.lines, parse(translation));
  }

  /** Returns -1 during an intro, an explicit gap or a marked outro. */
  index(time: number): number {
    if (!Number.isFinite(time)) return -1;
    const i = upperBound(this.lines, time) - 1;
    return i >= 0 && time < (this.lines[i].end ?? Infinity) ? i : -1;
  }

  /** Schedule one wakeup for the next change, even between lines or words. */
  nextBoundary(after: number): number | undefined {
    if (!Number.isFinite(after)) return;
    const next = upperBound(this.lines, after);
    const line = this.lines[next - 1];
    if (line && after < (line.end ?? Infinity)) {
      const word = upperBound(line.words, after);
      const end = line.words[word - 1]?.end;
      if (end !== undefined && end > after) return end;
      return line.words[word]?.start ?? line.end;
    }
    return this.lines[next]?.start;
  }
}

function validText(text: unknown): text is string {
  return typeof text === "string" && !!text.length && text.length <= MAX_TEXT &&
    !/[\x00-\x08\x0A-\x1F\x7F\u2028\u2029\uFFFD\uD800-\uDFFF]/u.test(text);
}

// A plugin's object belongs to another module graph. Keep only bounded cue
// data and use the host's own clock lookups, never callbacks from that graph.
function copyLines(doc: Pick<LyricDocument, "lines">): LyricLine[] {
  try {
    const rows = doc.lines;
    if (!Array.isArray(rows) || rows.length > MAX_LINES) return [];
    const lines: LyricLine[] = [];
    let wordsLeft = 32_768;
    let bytes = 0;
    const encoder = new TextEncoder();
    for (let i = 0, count = rows.length; i < count; i++) {
      const { start, end, text, translation, words } = rows[i];
      const previous = lines[i - 1];
      if (!validText(text) || !text.trim() || !Number.isFinite(start) || start < 0 || start > 86400 ||
          (end !== undefined && (!Number.isFinite(end) || end <= start || end > 86400)) ||
          (previous && (previous.start >= start || (previous.end ?? start) > start))) return [];
      if (previous && previous.end === undefined) {
        previous.end = start;
        const last = previous.words.at(-1);
        if (last && (last.start >= start || (last.end ?? 0) > start)) previous.words = [];
      }
      const line: LyricLine = { start, text, words: [] };
      if (end !== undefined) line.end = end;
      if (validText(translation)) line.translation = translation;
      bytes += encoder.encode(text + (line.translation ?? "")).length;
      if (bytes > MAX_BYTES) return [];
      // Invalid word cues degrade to a valid whole line.
      if (Array.isArray(words) && words.length <= text.length && words.length <= wordsLeft) {
        wordsLeft -= words.length;
        line.words = copyWords(words, line);
      }
      lines.push(line);
    }
    return lines;
  } catch { return []; } // A revoked plugin can also throw from a getter.
}

function copyWords(words: LyricWord[], line: LyricLine): LyricWord[] {
  const result: LyricWord[] = [];
  let cursor = 0;
  for (let i = 0, count = words.length; i < count; i++) {
    const { start, end, text } = words[i] ?? {};
    const previous = result[i - 1];
    if (!validText(text) || !line.text.startsWith(text, cursor) ||
        !Number.isFinite(start) || start < line.start || start >= (line.end ?? 86400) ||
        (previous && (previous.start >= start || (previous.end ?? start) > start)) ||
        (end !== undefined && (!Number.isFinite(end) || end <= start || end > (line.end ?? 86400)))) return [];
    result.push(end === undefined ? { start, text } : { start, end, text });
    cursor += text.length;
  }
  return cursor === line.text.length ? result : [];
}

function upperBound(items: LyricWord[], time: number): number {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid].start <= time) low = mid + 1;
    else high = mid;
  }
  return low;
}

function clipped(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  // NSH's QuickJS lacks Intl.Segmenter. Avoid stranding half a surrogate pair,
  // combining marks, skin tone modifiers or the parts of a joined emoji.
  let end = MAX_TEXT;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  while (end && (text[end - 1] === "\u200D" ||
    /^[\p{M}\u200D\u{1F3FB}-\u{1F3FF}]/u.test(text.slice(end, end + 2)))) {
    end -= /[\uDC00-\uDFFF]/.test(text[end - 1]) ? 2 : 1;
  }
  return text.slice(0, end);
}

function timecode(match: RegExpExecArray, offset: number): number {
  const ms = Number(match[1]) * 60_000 + Number(match[2]) * 1_000
    + Number((match[3] ?? "").padEnd(3, "0"));
  return Math.max(0, ms - offset) / 1_000;
}

function parse(source: string): LyricLine[] {
  if (!source || source.length > MAX_BYTES ||
    (source.length > MAX_BYTES / 3 && new TextEncoder().encode(source).length > MAX_BYTES)) return [];

  // A positive LRC offset means the lyric is shown earlier. Apply it once to
  // all timestamps, including a metadata tag supplied after the first verse.
  const offset = Number(/^[ \t\uFEFF]*\[offset:[ \t]*([+-]?\d{1,8})[ \t]*\]/im.exec(source)?.[1] ?? 0);
  const stamp = /\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\][ \t]*/y;
  const entries: LyricLine[] = [];
  for (const record of source.split(/\r\n?|\n/, 10_000)) {
    if (entries.length >= MAX_STAMPS) break;
    if (record.length > 16_384 || /[\x00-\x08\x0B-\x1F\uFFFD\uD800-\uDFFF]/u.test(record)) continue;
    const row = record.trim();
    const yrc = /^\[(\d{1,8}),(\d{1,8})\]/.exec(row);
    if (yrc) {
      const start = Number(yrc[1]) - offset;
      const end = start + Number(yrc[2]);
      if (end > Math.max(0, start)) {
        entries.push(parseText(row.slice(yrc[0].length).trim(), Math.max(0, start) / 1_000, offset, end / 1_000));
      }
      continue;
    }

    const times: number[] = [];
    let cursor = 0;
    stamp.lastIndex = 0;
    while (times.length + entries.length < MAX_STAMPS) {
      const match = stamp.exec(row);
      if (!match) break;
      times.push(timecode(match, offset));
      cursor = stamp.lastIndex;
    }
    if (!times.length) continue;
    // Never display unconsumed timestamps as the words of an oversized row.
    if (entries.length + times.length === MAX_STAMPS && stamp.test(row)) break;
    const line = parseText(row.slice(cursor), times[0], offset);
    if (times.length === 1) entries.push(line);
    else {
      // Inline cue times are absolute. Repeated lines cannot inherit them.
      for (const start of times) entries.push({ start, text: line.text, words: [] });
    }
  }

  entries.sort((a, b) => a.start - b.start);
  const lines: LyricLine[] = [];
  for (const entry of entries) {
    const last = lines[lines.length - 1];
    if (last?.start !== entry.start) {
      if (lines.length === MAX_LINES) {
        // The next marker still bounds the last retained row.
        last.end = Math.min(last.end ?? entry.start, entry.start);
        break;
      }
      lines.push(entry);
    } else if (!last.text) {
      lines[lines.length - 1] = entry;
    } else if (entry.text && entry.text !== last.text && entry.text !== last.translation) {
      last.translation = clipped(last.translation ? last.translation + " / " + entry.text : entry.text);
    }
  }

  // A blank timestamp closes the previous line without occupying a row.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], next = lines[i + 1]?.start;
    if (next !== undefined) line.end = Math.min(line.end ?? next, next);
    if (line.end === undefined) continue;
    const last = line.words[line.words.length - 1];
    if (last && (last.start >= line.end || (last.end ?? 0) > line.end)) line.words = [];
  }
  return lines.filter(line => line.text.length > 0);
}

function parseText(body: string, start: number, offset: number, end?: number): LyricLine {
  const yrc = end !== undefined;
  const markers = yrc ? /\((\d{1,8}),(\d{1,8}),\d{1,3}\)/g
    : /<(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?>/g;
  const line: LyricLine = { start, text: clipped(body), words: [] };
  if (yrc) line.end = end;
  if (!body.includes(yrc ? "(" : "<")) return line;

  // Strip recognized timing syntax even when broken timing forces line-level
  // fallback. Other punctuation (including literal angle brackets) stays text.
  const plain = body.replace(markers, "").trim();
  line.text = clipped(plain);
  if (!plain || plain === body || plain.length > MAX_TEXT) return line;
  let cursor = 0, at = start, until: number | undefined;
  const words: LyricWord[] = [];
  function append(to: number) {
    if (to <= cursor) return;
    const part = body.slice(cursor, to);
    const text = words.length ? part : part.trimStart();
    if (!text) return;
    words.push(until === undefined ? { start: at, text } : { start: at, end: until, text });
  }

  for (const mark of body.matchAll(markers)) {
    append(mark.index);
    const ms = Number(mark[1]) - offset;
    const next = yrc ? Math.max(0, ms) / 1_000 : timecode(mark, offset);
    if (next < at || next > (end ?? Infinity) || next < (until ?? 0) ||
      (words.length && next <= words[words.length - 1].start)) return line;
    at = next;
    until = yrc ? (ms + Number(mark[2])) / 1_000 : undefined;
    if (until !== undefined && (until <= at || until > (end ?? Infinity))) return line;
    cursor = mark.index + mark[0].length;
  }
  append(body.length);
  while (words.length) {
    const last = words[words.length - 1];
    last.text = last.text.trimEnd();
    if (last.text) break;
    words.pop();
  }
  if (!words.length || words.map(word => word.text).join("") !== plain) return line;
  if (!yrc && cursor === body.length && at > start) line.end = at;
  if (words.length > 1 || body.startsWith("<") || yrc) line.words = words;
  return line;
}

function attachTranslations(lines: LyricLine[], translations: LyricLine[]) {
  // Each translation may only fill its nearest original. This keeps a missing
  // line from shifting later translations and protects existing inline pairs.
  const distances: number[] = lines.map(line => line.translation ? 0 : 251);
  let i = 0;
  for (const translation of translations) {
    const ms = Math.round(translation.start * 1_000);
    const distance = (line: LyricLine) => Math.abs(Math.round(line.start * 1_000) - ms);
    while (i + 1 < lines.length && distance(lines[i + 1]) <= distance(lines[i])) i++;
    const delta = distance(lines[i]);
    if (delta < distances[i] && translation.text !== lines[i].text) {
      lines[i].translation = translation.text;
      distances[i] = delta;
    }
  }
}
