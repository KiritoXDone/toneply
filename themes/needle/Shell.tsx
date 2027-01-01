import { h, type Theme } from "@toneply/theme";

// Large virtualized collections, transport and track-following lyrics are
// public SDK widgets. A theme can also supply any of these areas from scratch.
const needle: Theme = {
  shell: (s) =>
    s.immersive ? (
      <slot name="player" />
    ) : (
      <view style={{ flex: 1, backgroundColor: s.colors.paper }}>
        <view style={{ flex: 1, flexDirection: "row" }}>
          <native name="sidebar" />
          <view key="page" style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
            <native name="topbar" />
            <slot name={s.page === "home" ? "home" : "library"} />
          </view>
        </view>
        <slot name="playerBar" />
      </view>
    ),
  home: () => <native name="content" />,
  library: () => <native name="content" />,
  player: () => <native name="stage" />,
  playerBar: () => <native name="bar" />,
  queue: () => <native name="queue" />,
  lyrics: () => <native name="lyrics" />,
  mini: () => <native name="mini" />,
  desktopLyrics: () => <native name="floating" />,
};
export default needle;
