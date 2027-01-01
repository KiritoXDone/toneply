import { h, type Press, type Screen } from "@toneply/theme";

// Opt in by importing this helper and subscribing the calling slot to sources.
// The original Waterline entry point stays independent of newer host features.
export function sourceButtons(s: Screen) {
  const stream = s.stream;
  const current = s.sources?.find(item => item.key === stream?.source);
  const browsing = s.sources?.find(item => item.active && item.enabled);
  const badge = stream?.live ? "直播 · " : stream?.preview ? "试听 · " : "";
  function button(key: string, title: string, action: Press) {
    return (
      <view key={key} label={title} press={action} style={{
        height: 34, maxWidth: 150, paddingHorizontal: 12, justifyContent: "center",
        backgroundColor: s.colors.surface, borderRadius: 17,
      }}>
        <text style={{ color: s.colors.ink, fontSize: 13, lines: 1 }}>{title}</text>
      </view>
    );
  }
  return (
    <view style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      {button("sources", "音乐来源", "openSources")}
      {current && button("origin", badge + current.name, { type: "source", key: current.key })}
      {current?.capabilities.includes("quality") &&
        button("quality", stream?.format || stream?.quality || "音质", "openQuality")}
      {current?.capabilities.includes("comments") && button("comments", "评论", "openComments")}
      {browsing?.capabilities.includes("devices") && button("devices", "设备", "openDevices")}
    </view>
  );
}
