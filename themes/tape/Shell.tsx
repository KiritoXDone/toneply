import { h, time, type Press, type Screen, type Theme } from "@toneply/theme";
import { accent, cassette, center, milk, paint, row } from "./Cassette";

function top(s: Screen, faceB = false) {
  const body = paint(s);
  const tab = (label: string, press: Press, active: boolean) => (
    <view
      label={label}
      selected={active}
      press={press}
      style={{
        ...center,
        height: 31,
        paddingHorizontal: 15,
        borderRadius: 6,
        backgroundColor: active ? "#212220" : "transparent",
        transition: 140,
      }}
    >
      <text style={{ fontWeight: 600, fontSize: 13, color: active ? milk : body.text }}>{label}</text>
    </view>
  );
  return (
    <view
      dragWindow
      style={{
        ...row,
        paddingLeft: s.safeArea.left + 20,
        paddingRight: s.safeArea.right + 18,
        height: s.viewport.short ? 52 : 64,
        gap: 8,
        backgroundColor: body.body,
      }}
    >
      <view style={{ flex: 1, gap: 2 }}>
        <text style={{ fontSize: 15, fontWeight: 800, color: body.text, letterSpacing: -0.3 }}>Toneply</text>
        <text style={{ fontSize: 10, font: "mono", color: body.sub, letterSpacing: 1.8 }}>TP-01 DECK</text>
      </view>
      {tab("A  磁带", { type: "go", page: "home" }, !faceB && s.page === "home")}
      {tab("B  歌词", "stage", faceB)}
      {tab("曲库", { type: "go", page: "local" }, !faceB && s.page !== "home")}
      <view label="打开音乐" press="open" style={{ ...center, width: 36, height: 34 }}>
        <icon name="folder" color={body.text} size={18} />
      </view>
      <view label="主题与搭配" press="themes" style={{ ...center, width: 36, height: 34 }}>
        <icon name="layers" color={body.text} size={18} />
      </view>
      <view label="设置" press="settings" style={{ ...center, width: 36, height: 34 }}>
        <icon name="prefs" color={body.text} size={18} />
      </view>
    </view>
  );
}

const tape: Theme = {
  shell: (s) => {
    if (s.immersive) return <slot name="player" />;
    const face = s.page === "home";
    return (
      <view style={{ flex: 1, backgroundColor: s.colors.paper }}>
        {top(s)}
        {face ? (
          <slot name="home" />
        ) : (
          <view style={{ flex: 1, minHeight: 0 }}>
            <view style={{ ...row, gap: 20, height: 44, paddingHorizontal: 24 }}>
              {(["local", "library", "history", "likes"] as const).map((page, i) => (
                <view
                  label={["本机音乐", "音乐库", "最近播放", "喜欢"][i]}
                  press={{ type: "go", page }}
                  style={{ paddingVertical: 6 }}
                >
                  <text
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: s.page === page ? s.colors.accent : s.colors.dim,
                    }}
                  >
                    {["本机音乐", "音乐库", "最近播放", "喜欢"][i]}
                  </text>
                </view>
              ))}
              <view style={{ flex: 1 }} />
              <view label="搜索" press="search">
                <icon name="search" size={18} color={s.colors.text} />
              </view>
            </view>
            <slot name="library" />
          </view>
        )}
        <slot name="playerBar" />
      </view>
    );
  },
  home: cassette,
  player: (s) => (
    <view style={{ flex: 1, backgroundColor: "#1B1D1D" }}>
      {top(s, true)}
      <view style={{ flex: 1, minHeight: 0, alignItems: "center", paddingVertical: 12 }}>
        <view style={{ flex: 1, width: "86%", maxWidth: 790, minHeight: 0 }}>
          <slot name="lyrics" full />
        </view>
      </view>
      <slot name="playerBar" />
    </view>
  ),
  playerBar: (s) => {
    const m = paint(s),
      small = s.viewport.short;
    function key(icon: string, label: string, press: Press, primary = false) {
      return (
        <view
          key={"key-" + icon}
          label={label}
          press={press}
          style={{
            ...center,
            flex: 1,
            height: small ? 46 : 58,
            backgroundColor: primary ? accent(s) : m.key,
            material: "raised",
            borderRadius: 5,
            gap: 4,
          }}
        >
          <icon name={icon} size={primary ? 20 : 17} color={primary ? "#FFFFFF" : m.text} />
          <text style={{ font: "mono", color: primary ? "#FFFFFF" : m.sub, fontSize: 10, letterSpacing: 1 }}>
            {label}
          </text>
        </view>
      );
    }
    return (
      <view
        style={{
          backgroundColor: m.body,
          paddingHorizontal: 24,
          paddingBottom: small ? 12 : 17,
          alignItems: "center",
        }}
      >
        <view style={{ width: "100%", maxWidth: 788, gap: 1 }}>
          <native name="seek" inverse={s.options.caseColor === "carbon"} />
          <view style={{ ...row, gap: 16 }}>
            <view label="迷你播放器" press="mini" style={{ ...center, width: 50, height: 46 }}>
              <icon name="small" size={19} color={m.text} />
            </view>
            <view style={{ ...row, gap: 5, flex: 1, padding: 4, borderRadius: 8, backgroundColor: "#262624" }}>
              {key("prev", "上一首", "previous")}
              {key("left", "−10 秒", { type: "seek", value: Math.max(0, (s.position ?? 0) - 10) })}
              {key(s.intended ? "pause" : "play", s.intended ? "暂停" : "播放", "toggle", true)}
              {key("right", "+10 秒", { type: "seek", value: Math.min(s.duration, (s.position ?? 0) + 10) })}
              {key("next", "下一首", "next")}
            </view>
            <view label="播放队列" press="queue" style={{ ...center, width: 50, height: 46 }}>
              <icon name="queue" size={19} color={m.text} />
            </view>
          </view>
        </view>
      </view>
    );
  },
  lyrics: (s) => {
    const doc = s.lyrics,
      now = doc?.index ?? 0;
    const lines = doc?.lines.filter((l) => Math.abs(l.index - Math.max(0, now)) <= (s.viewport.short ? 1 : 2));
    return (
      <view style={{ ...center, flex: 1, gap: 16, overflow: "hidden" }}>
        {lines?.length ? (
          lines.map((line) => (
            <view
              key={"line-" + line.index}
              label={line.text || "跳到这句"}
              press={{ type: "line", value: line.index }}
              style={{ ...center, gap: 6 }}
            >
              <text
                style={{
                  lines: 2,
                  font: "editorial",
                  fontWeight: 600,
                  color: line.index === now ? milk : "#96978F",
                  textAlign: "center",
                  fontSize: line.index === now ? Math.min(s.viewport.short ? 28 : 38, doc!.fontSize + 4) : 17,
                }}
              >
                {line.text}
              </text>
              {line.index === now && !!line.translation && (
                <text style={{ textAlign: "center", fontSize: 15, color: "#F5B065" }}>{line.translation}</text>
              )}
            </view>
          ))
        ) : (
          <text style={{ color: milk, fontSize: 22 }}>{s.track?.title || "暂无歌词"}</text>
        )}
      </view>
    );
  },
  mini: (s) => (
    <view style={{ ...row, flex: 1, gap: 14, backgroundColor: "#1B1D1D", paddingHorizontal: 15 }}>
      <cover size={52} radius={5} />
      <view style={{ flex: 1, minWidth: 0, gap: 5 }}>
        <text style={{ fontSize: 14, color: milk }}>{s.track?.title || "磁带机"}</text>
        <text style={{ font: "mono", fontSize: 13, color: "#FFA941" }}>
          {time(s.position ?? 0) + "    TP-01"}
        </text>
      </view>
      <native name="transport" compact inverse />
    </view>
  ),
  desktopLyrics: (s) => {
    const line = s.lyrics?.lines.find((line) => line.index === s.lyrics?.index);
    return (
      <text
        style={{
          color: "#FFCE83",
          fontSize: Math.min(33, s.lyrics?.fontSize ?? 26),
          fontWeight: 700,
          textAlign: "center",
        }}
      >
        {line?.text || s.track?.title || "Toneply"}
      </text>
    );
  },
  onEvent: (s, e) => {
    if (e.kind === "shortcut" && e.name === "b") return "stage";
    if (e.name === "spool" && e.kind === "end" && Math.abs(e.dx) > 0.02)
      return { type: "seek", value: s.duration * e.x };
  },
};
export default tape;
