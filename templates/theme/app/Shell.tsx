import { h, time, type Screen, type Shape, type Theme, type Press, type Style } from "@toneply/theme";

const night = "#0B1517",
  salt = "#EBF5F3",
  shade = "#86B1B5",
  sea = "#101F23";
const row: Style = { flexDirection: "row", alignItems: "center" };
const center: Style = { alignItems: "center", justifyContent: "center" };
function glow(s: Screen) {
  return s.options.light === "jade" ? "#2EE6C5" : s.options.light === "ice" ? "#84CEFF" : "#F2B84B";
}

function control(icon: string, label: string, press: Press, color = salt) {
  return (
    <view key={"button-" + icon} label={label} press={press} style={{ ...center, width: 42, height: 40 }}>
      <icon name={icon} size={20} color={color} />
    </view>
  );
}
function navigation(s: Screen) {
  const field = s.customPage === "sound";
  return (
    <view
      dragWindow
      style={{
        ...row,
        height: 62,
        paddingLeft: s.safeArea.left + 18,
        paddingRight: s.safeArea.right + 14,
        gap: 8,
        backgroundColor: night,
      }}
    >
      <text style={{ flex: 1, color: glow(s), font: "mono", fontSize: 13, letterSpacing: 3 }}>WATERLINE</text>
      {!!s.ownsShell && (
        <view
          key="sound"
          label={field ? "进入歌词" : "打开声场"}
          selected={field}
          press={field ? "stage" : { type: "page", name: "sound" }}
          style={{ ...row, height: 32, gap: 8, paddingHorizontal: 12, backgroundColor: sea, borderRadius: 16 }}
        >
          <icon name={field ? "lyrics" : "radio"} size={16} color={glow(s)} />
          <text style={{ color: salt, fontWeight: 600, fontSize: 13 }}>{field ? "歌词" : "声场"}</text>
        </view>
      )}
      {control("home", "首页", { type: "go", page: "home" })}
      {control("folder", "本机音乐", { type: "go", page: "local" })}
      {control("music", "听歌", "stage")}
      {control("layers", "主题与搭配", "themes")}
      {control("prefs", "设置", "settings")}
    </view>
  );
}

// A Shell-owned page: the host keeps the previous navigation position and
// handles Escape. The native meter draws independently of the theme VM.
function sound(s: Screen) {
  const color = glow(s),
    small = s.viewport.short;
  const mark: Style = { font: "mono", fontSize: 11, letterSpacing: 1.5, color: shade };
  const grid: Shape[] = [];
  for (let i = 0; i <= 20; i++) {
    grid.push(["line", i * 40, 0, i * 40, 275, i % 5 ? "#162A2F" : "#234347", 1]);
    grid.push(["line", i * 40, 275, i * 40, i % 5 ? 280 : 287, "#568C8D", 1]);
  }
  for (let i = 0; i <= 5; i++) grid.push(["line", 0, i * 55, 800, i * 55, "#1C3538", 1]);
  const status = !s.track
    ? "请选择歌曲"
    : s.loading
      ? "准备播放…"
      : !s.playing
        ? "已暂停 · 空格播放"
        : s.reducedMotion
          ? "已减少动态效果"
          : "播放中";
  return (
    <view key="field" style={{ flex: 1, backgroundColor: night }}>
      {navigation(s)}
      <view
        style={{
          flex: 1,
          alignItems: "center",
          paddingHorizontal: small ? 34 : 60,
          paddingVertical: small ? 12 : 36,
        }}
      >
        <view style={{ flex: 1, width: "100%", maxWidth: 940, gap: small ? 12 : 22 }}>
          <view style={{ ...row, gap: 15 }}>
            <cover size={small ? 48 : 64} radius={6} />
            <view style={{ flex: 1, gap: 6 }}>
              <text style={{ fontSize: small ? 19 : 24, fontWeight: 600, color: salt }}>
                {s.track?.title || "声场"}
              </text>
              <text style={{ fontSize: 14, color: shade }}>{s.track?.artist || "Toneply"}</text>
            </view>
            <text style={{ ...mark, color }}>{s.state.wave ? "WAVEFORM" : "SPECTRUM"}</text>
          </view>
          <view
            key="scope"
            label="切换波形和频谱"
            press={{ type: "event", name: "meter" }}
            style={{ flex: 1, minHeight: 0, paddingBottom: 12 }}
          >
            <canvas
              width={800}
              height={290}
              shapes={grid}
              style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%" }}
            />
            <native name={s.state.wave ? "waveform" : "spectrum"} color={color} />
          </view>
          <view style={{ ...row, justifyContent: "space-between" }}>
            <text style={{ color: shade, fontSize: 13 }}>{status}</text>
            <text style={mark}>W · 切换视图 ESC · 返回</text>
          </view>
          <native name="progress" inverse />
        </view>
      </view>
      <slot name="playerBar" />
    </view>
  );
}
function scale(s: Screen) {
  const w = 600,
    x = w * (s.fraction ?? 0),
    color = glow(s);
  const marks: Shape[] = [
    ["gradient", 0, 5, w, 39, "#173E43", night],
    ["line", 0, 5, w, 5, "#315054", 1],
    ["line", 0, 5, x, 5, color, 2],
    ["circle", x, 5, 4, color],
  ];
  if (s.options.ruler === "show") {
    for (let i = 0; i <= 60; i++)
      marks.push(["line", i * 10, 9, i * 10, i % 5 === 0 ? 24 : 15, "#55888A", 0.8]);
  }
  return (
    <view label="点按或拖动水线定位" key="ruler" gesture="seek" style={{ width: "100%", gap: 3 }}>
      <canvas width={w} height={44} shapes={marks} style={{ width: "100%", height: 44 }} />
      <view style={{ ...row, justifyContent: "space-between" }}>
        <text style={{ color, font: "mono", fontSize: 13 }}>{time(s.position ?? 0)}</text>
        <text style={{ color: shade, font: "mono", fontSize: 13 }}>{time(s.duration)}</text>
      </view>
    </view>
  );
}

const waterline: Theme = {
  shell: (s) =>
    s.customPage === "sound" ? (
      sound(s)
    ) : s.immersive ? (
      <slot name="player" />
    ) : (
      <view style={{ flex: 1, backgroundColor: s.colors.paper }}>
        {navigation(s)}
        <view style={{ flex: 1, minHeight: 0 }}>
          <slot name={s.page === "home" ? "home" : "library"} />
        </view>
        <slot name="playerBar" />
      </view>
    ),
  player: (s) => (
    <view style={{ flex: 1, backgroundColor: night }}>
      {navigation(s)}
      <view style={{ ...center, flex: 1, minHeight: 0, paddingHorizontal: 42 }}>
        <view style={{ width: "100%", maxWidth: 900, gap: 18, flex: 1, paddingVertical: 22 }}>
          <view style={{ ...row, gap: 16 }}>
            <cover size={56} radius={6} />
            <view style={{ flex: 1, gap: 6 }}>
              <text style={{ fontWeight: 600, color: salt, fontSize: 18 }}>{s.track?.title || "水线"}</text>
              <text style={{ fontSize: 13, color: shade }}>{s.track?.artist || "Toneply"}</text>
            </view>
            <view
              key="meter"
              label="切换波形和频谱"
              press={{ type: "event", name: "meter" }}
              style={{ width: 114, height: 45 }}
            >
              <native name={s.state.wave ? "waveform" : "spectrum"} color={glow(s)} />
            </view>
          </view>
          <slot name="lyrics" full />
          {scale(s)}
        </view>
      </view>
      <slot name="playerBar" />
    </view>
  ),
  playerBar: (s) => (
    <view style={{ ...row, height: 82, backgroundColor: sea, paddingHorizontal: 24, gap: 14 }}>
      <view style={{ ...row, flex: 1, minWidth: 0, gap: 12 }} label="展开或收起播放页" press="stage">
        <cover size={44} radius={4} />
        <text style={{ color: salt, fontWeight: 600, fontSize: 14, flex: 1 }}>{s.track?.title || "水线"}</text>
      </view>
      <view style={{ ...row, gap: 12 }}>
        {control("prev", "上一首", "previous")}
        {control(s.intended ? "pause" : "play", s.intended ? "暂停" : "播放", "toggle", glow(s))}
        {control("next", "下一首", "next")}
      </view>
      <view style={{ ...row, flex: 1, justifyContent: "flex-end", gap: 6 }}>
        {control("lyrics", "桌面歌词", "desktop")}
        {control("small", "迷你播放器", "mini")}
        {control("queue", "播放队列", "queue")}
      </view>
    </view>
  ),
  lyrics: (s) => {
    const doc = s.lyrics,
      i = doc?.index ?? -1;
    const line = doc?.lines.find((item) => item.index === i),
      next = doc?.lines.find((item) => item.index === i + 1);
    return (
      <view style={{ ...center, flex: 1, gap: 20 }}>
        <text
          style={{
            font: "editorial",
            color: salt,
            fontWeight: 600,
            fontSize: Math.min(46, (doc?.fontSize ?? 28) + 8),
            textAlign: "center",
            lines: 2,
          }}
        >
          {line?.text || s.track?.title || "水线"}
        </text>
        <view style={{ width: 42, height: 2, backgroundColor: glow(s) }} />
        <text style={{ color: shade, fontSize: 17, textAlign: "center", lines: 2 }}>
          {(s.options.sub === "translation" && line?.translation) || next?.text || s.track?.artist || "Toneply"}
        </text>
      </view>
    );
  },
  mini: (s) => (
    <view style={{ ...row, flex: 1, gap: 14, backgroundColor: sea, paddingHorizontal: 14 }}>
      <view style={{ flex: 1, gap: 8, minWidth: 0 }}>
        <text style={{ fontSize: 14, color: salt }}>{s.track?.title || "水线"}</text>
        <text style={{ font: "mono", fontSize: 12, color: glow(s) }}>{time(s.position ?? 0)}</text>
      </view>
      <native name="transport" compact inverse />
    </view>
  ),
  settings: (s) => (
    <view style={{ padding: 14, borderRadius: 10, gap: 8, backgroundColor: sea }}>
      <text style={{ font: "mono", color: glow(s), letterSpacing: 3, fontSize: 12 }}>WATERLINE / 01</text>
      <text style={{ color: salt, fontSize: 13 }}>拖动水线定位，按 W 切换波形和频谱。</text>
    </view>
  ),
  onEvent: (s, e) => {
    if (e.name === "seek" && e.kind === "end") return { type: "seek", value: s.duration * e.x };
    if (e.name === "w" || e.name === "meter") return { type: "set", key: "wave", value: !s.state.wave };
  },
};
export default waterline;
