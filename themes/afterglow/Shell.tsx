import { h, type Screen, type Style, type Theme } from "@toneply/theme";

const bright = "#F7EFE6";
const note = "#B8A99A";
const ink = "#181310D9";
const tint = (s: Screen, desktop = false) =>
  s.options.hue === "gold"
    ? "#FFD278"
    : s.options.hue === "scarlet"
      ? "#FF887E"
      : desktop
        ? "#FFA45B"
        : "#F28C48";

type Line = NonNullable<Screen["lyrics"]>["lines"][number];
function primary(s: Screen, line: Line, style: Style, desktop = false) {
  const { index, words, word } = s.lyrics!;
  if (
    s.reducedMotion ||
    index !== line.index ||
    !words?.[word] ||
    words.map((w) => w.text).join("") !== line.text
  )
    return <text style={style}>{line.text}</text>;
  // Native inline text wraps the three runs as a single sentence. No
  // per-character timers, and un-timed lines never receive fake progress.
  const before = words
    .slice(0, word)
    .map((w) => w.text)
    .join("");
  const after = words
    .slice(word + 1)
    .map((w) => w.text)
    .join("");
  const runs: [string, string][] = [];
  if (before) runs.push([before, bright]);
  runs.push([words[word].text, tint(s, desktop)]);
  if (after) runs.push([after, desktop ? "#F5E3CF" : "#BDAEA1"]);
  return <text style={style} label={line.text} runs={runs} />;
}

const theme: Theme = {
  lyrics: (s) => {
    const narrow = s.viewport.short || s.viewport.compact;
    const centered = s.options.align === "center";
    const muted = s.options.contrast === "clear" ? "#D5C7B8" : "#AB9C8E";
    const doc = s.lyrics;
    const size = Math.min(narrow ? 22 : 29, Math.max(narrow ? 19 : 24, doc?.fontSize ?? 27));
    const spacing = narrow ? 14 : 22;
    const radius = narrow ? 1 : 2;
    const active = doc?.index ?? -1;
    const rows = doc?.lines.filter((row) =>
      active < 0 ? row.index < radius + 1 : Math.abs(row.index - active) <= radius
    );
    const textAlign = centered ? "center" : "left";
    return (
      <view
        key="poem"
        style={{
          flex: 1,
          backgroundColor: ink,
          borderRadius: 18,
          overflow: "hidden",
          justifyContent: "center",
          alignItems: "center",
          padding: narrow ? 16 : 28,
          gap: spacing,
        }}
      >
        {!rows?.length && (
          <view style={{ alignItems: "center", gap: 12 }}>
            <text style={{ font: "editorial", color: bright, fontSize: size }}>{s.track?.title ?? "余晖"}</text>
            <text style={{ fontSize: 14, color: note }}>暂无同步歌词</text>
          </view>
        )}
        {rows?.map((line) => {
          const on = line.index === active;
          const fontSize = on ? size : Math.round(size * 0.76);
          return (
            <view
              key={"line-" + line.index}
              label={"跳到 " + line.text}
              press={{ type: "line", value: line.index }}
              selected={on}
              style={{ width: "100%", maxWidth: size * 22, gap: 5, paddingHorizontal: 13 }}
            >
              {on && (
                <view
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 4,
                    bottom: 4,
                    width: 2,
                    borderRadius: 1,
                    backgroundColor: tint(s),
                  }}
                />
              )}
              {primary(s, line, {
                font: "editorial",
                color: on ? bright : muted,
                fontSize,
                fontWeight: on ? 700 : 500,
                lineHeight: Math.ceil(fontSize * (narrow ? 1.38 : 1.45)),
                lines: on ? 3 : 1,
                textAlign,
              })}
              {on && !!line.translation && (
                <text
                  style={{ fontSize: Math.round(size * 0.62), color: note, textAlign, lines: narrow ? 1 : 2 }}
                >
                  {line.translation}
                </text>
              )}
            </view>
          );
        })}
      </view>
    );
  },
  desktopLyrics: (s) => {
    const doc = s.lyrics;
    const line = doc?.lines.find((l) => l.index === doc.index);
    const secondary = line ? line.translation : s.track?.artist;
    const style: Style = {
      fontSize: Math.min(35, doc?.fontSize ?? 30),
      fontWeight: 700,
      font: "editorial",
      textAlign: "center",
      lines: 1,
      color: bright,
    };
    return (
      <view style={{ gap: 3, alignItems: "center", justifyContent: "center" }}>
        {line ? primary(s, line, style, true) : <text style={style}>{s.track?.title ?? "Toneply"}</text>}
        {!!secondary && (
          <text style={{ fontSize: 18, color: "#F5E3CF", textAlign: "center", lines: 1 }}>{secondary}</text>
        )}
      </view>
    );
  },
};
export default theme;
