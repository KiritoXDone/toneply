import type { Track } from "./media";

const variantPatterns: readonly [string, RegExp][] = [
  ["live", /\b(?:live|concert|unplugged|acoustic)\b|现场|演唱会|live版/i],
  ["instrumental", /\b(?:instrumental|karaoke|off\s*vocal|backing\s*track)\b|伴奏|纯音乐|无人声|消音|卡拉ok|ktv/i],
  ["remix", /\b(?:remix|dj|club\s*mix|mashup|bootleg|edit)\b|dj版|电音版|混音/i],
  ["cover", /\b(?:cover|tribute)\b|翻唱/i],
  ["speed", /\b(?:sped\s*up|speed\s*up|slowed|nightcore)\b|加速版|降调版|变速/i],
  ["piano", /\b(?:piano\s*ver|guitar\s*ver)\b|钢琴版|吉他版|八音盒|古筝版/i],
];

const bracketNoise = /\s*[\(\[（【](?:feat\.?|ft\.?|explicit|remaster(?:ed)?(?:\s*\d{4})?|single|version|ver\.?|电视(?:剧|连续剧)?[^)\]）】]*|电影[^)\]）】]*|动画[^)\]）】]*|主题曲|片尾曲|片头曲|插曲)[^)\]）】]*[\)\]）】]/gi;
const trailingFeat = /\s+(?:feat\.?|ft\.?)\s+.+$/i;

export function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function baseTitle(title: string): string {
  const stripped = title
    .normalize("NFKC")
    .replace(bracketNoise, "")
    .replace(trailingFeat, "");
  return normalizeText(stripped) || normalizeText(title);
}

export function artistTokens(artist: string): string[] {
  const raw = artist.normalize("NFKC").trim();
  if (!raw || raw === "未知歌手" || raw.toLowerCase() === "unknown artist") return [];
  const parts = raw
    .split(/\s*(?:\/|&|,|、|;|；|\bfeat\.?\b|\bft\.?\b|×|x(?=\s))\s*/i)
    .map(normalizeText)
    .filter(Boolean);
  return [...new Set(parts)];
}

export function variantFlags(title: string): Set<string> {
  const text = title.normalize("NFKC");
  const flags = new Set<string>();
  for (const [name, pattern] of variantPatterns) {
    if (pattern.test(text)) flags.add(name);
  }
  return flags;
}

/** Score a candidate track against the requested track; 0 means rejected. */
export function scoreFallbackCandidate(target: Track, candidate: Track): number {
  const targetFull = normalizeText(target.title);
  const candFull = normalizeText(candidate.title);
  const targetBase = baseTitle(target.title);
  const candBase = baseTitle(candidate.title);
  if (!targetBase || !candBase) return 0;

  let score = 0;
  if (targetFull === candFull) score += 60;
  else if (targetBase === candBase) score += 52;
  else if (candBase.includes(targetBase) || targetBase.includes(candBase)) {
    const ratio = Math.min(targetBase.length, candBase.length) / Math.max(targetBase.length, candBase.length);
    if (ratio < 0.5) return 0;
    score += 34;
  } else {
    return 0;
  }

  // Guard against mismatched variants (e.g. Live, Instrumental, DJ, Cover, Sped Up).
  const targetVariants = variantFlags(target.title);
  const candVariants = variantFlags(candidate.title);
  for (const flag of candVariants) {
    if (!targetVariants.has(flag)) return 0;
  }
  for (const flag of targetVariants) {
    if (!candVariants.has(flag)) score -= 18;
    else score += 6;
  }

  // Artist check: require at least one overlapping artist when both sides provide artists.
  const targetArtists = artistTokens(target.artist);
  const candArtists = artistTokens(candidate.artist);
  if (targetArtists.length && candArtists.length) {
    let matched = 0;
    for (const a of targetArtists) {
      if (candArtists.some(b => b === a || (Math.min(a.length, b.length) >= 2 && (b.includes(a) || a.includes(b))))) {
        matched++;
      }
    }
    if (!matched) return 0;
    score += Math.round((matched / targetArtists.length) * 32);
  } else {
    score += 8;
  }

  // Duration guard: reject tracks whose durations diverge too far.
  if (target.duration > 0 && candidate.duration > 0) {
    const diff = Math.abs(target.duration - candidate.duration);
    if (diff > 12) return 0;
    if (diff <= 3) score += 20;
    else if (diff <= 6) score += 12;
    else score += 4;
  }

  // Bonus for matching album title.
  const targetAlbum = baseTitle(target.album);
  const candAlbum = baseTitle(candidate.album);
  if (targetAlbum && candAlbum && (targetAlbum === candAlbum || candAlbum.includes(targetAlbum) || targetAlbum.includes(candAlbum))) {
    score += 8;
  }

  return score >= 70 ? score : 0;
}

/** Rank candidate tracks from best to worst, filtering out rejected matches. */
export function rankFallbackCandidates(target: Track, candidates: readonly Track[], limit = 3): Track[] {
  const scored: { track: Track; score: number; index: number }[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const track = candidates[i];
    if (!track || track.id === target.id) continue;
    const score = scoreFallbackCandidate(target, track);
    if (score > 0) scored.push({ track, score, index: i });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map(item => item.track);
}

/** Build a clean search query for cross-source audio matching. */
export function fallbackSearchQuery(track: Track): string {
  const title = track.title.normalize("NFKC").replace(bracketNoise, "").trim() || track.title.trim();
  const artists = artistTokens(track.artist);
  return artists.length ? `${title} ${artists[0]}`.trim() : title;
}

/** Sanitize user-configured fallback source order (allows "local" and valid source keys). */
export function sanitizeFallbackSources(raw: unknown, validKey: (value: unknown) => value is string): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || seen.has(item)) continue;
    if (item !== "local" && !validKey(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= 24) break;
  }
  return out;
}
