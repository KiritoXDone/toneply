import { h, time, type Screen, type Shape, type Style } from "@toneply/theme";

export const accent = (s: Screen) =>
  s.options.insert === "bay" ? "#208488" : s.options.insert === "accent" ? s.colors.accent : "#E85327";
export const center: Style = { alignItems: "center", justifyContent: "center" };
export const row: Style = { flexDirection: "row", alignItems: "center" };
export const ink = "#212222",
  milk = "#ECEAE0";
export const paint = (s: Screen) =>
  s.options.caseColor === "carbon"
    ? { body: "#343534", key: "#424341", text: "#ECEBE3", line: "#555652", sub: "#ACAFA9" }
    : { body: "#DAD9D0", key: "#EFEFE9", text: "#212220", line: "#B9BAB2", sub: "#63635D" };

function Reel({ size, progress }: { size: number; progress: number }) {
  const shapes: Shape[] = [
    ["circle", 60, 60, 59, "#171717"],
    ["circle", 60, 60, 53, "#2D2B27"],
    ["circle", 60, 60, 29 + Math.sqrt(progress) * 27, "#0D0D0D"],
    ["circle", 60, 60, 24, "#E7E6DC"],
    ["circle", 60, 60, 17, ink],
  ];
  for (let i = 0; i < 6; i++) {
    const t = (i * Math.PI) / 3,
      x = Math.cos(t),
      y = Math.sin(t);
    shapes.push(["line", 60 + x * 13, 60 + y * 13, 60 + x * 19, 60 + y * 19, milk, 5]);
    shapes.push(["circle", 60 + x * 39, 60 + y * 39, 2, "#FFFFFF42"]);
  }
  return <canvas width={120} height={120} shapes={shapes} style={{ width: size, height: size, spin: 3600 }} />;
}

export function cassette(s: Screen) {
  const wide = Math.min(
    532,
    Math.max(296, Math.round((s.viewport.height - 293) * 1.58)),
    Math.round(s.viewport.width * 0.57)
  );
  const tall = Math.round(wide / 1.58),
    u = wide / 500;
  const color = accent(s),
    fraction = s.fraction ?? 0;
  const screws: Shape[] = [];
  for (const x of [17, 483])
    for (const y of [16, 300])
      screws.push(
        ["circle", x, y, 7, "#101110"],
        ["circle", x, y, 4, "#656763"],
        ["line", x - 2, y + 2, x + 2, y - 2, "#242421", 1.5]
      );
  const drawing: Shape[] = [
    ["gradient", 0, 0, 500, 316, "#414241", "#161717"],
    ["path", "M52 316 L79 260 L421 260 L448 316 Z", "#343534"],
    ["path", "M52 315 L79 260 L421 260 L448 315", "#555753", 1.2],
    ["circle", 105, 291, 13, "#111211"],
    ["circle", 395, 291, 13, "#111211"],
    ["circle", 165, 289, 8, "#101111"],
    ["circle", 335, 289, 8, "#101111"],
    ["circle", 250, 275, 5, "#171917"],
    ...screws,
  ];
  for (let i = 0; i < 25; i++)
    drawing.push(
      ["line", 16, 64 + i * 7, 23, 64 + i * 7, "#FFFFFF2A", 2],
      ["line", 477, 64 + i * 7, 484, 64 + i * 7, "#FFFFFF2A", 2]
    );
  return (
    <view
      style={{ ...center, flex: 1, minHeight: 0, backgroundColor: "#1B1D1D", gap: s.viewport.short ? 11 : 18 }}
    >
      <view style={{ ...row, width: wide, justifyContent: "space-between" }}>
        <view style={{ ...row, gap: 8 }}>
          <view
            style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: s.playing ? "#FD692F" : "#595B57" }}
          />
          <text style={{ font: "mono", letterSpacing: 2, fontSize: 11, color: "#CCCCC0" }}>
            {s.playing ? "PLAY" : s.loading ? "LOAD" : "READY"}
          </text>
        </view>
        <view
          style={{
            ...row,
            gap: 11,
            paddingHorizontal: 14,
            paddingVertical: 5,
            borderRadius: 5,
            backgroundColor: "#0C0E0D",
            material: "inset",
          }}
        >
          <text style={{ font: "mono", fontSize: 17, color: "#FFB03E" }}>{time(s.position ?? 0)}</text>
          <text style={{ font: "mono", fontSize: 12, color: "#A7874D" }}>{"/  " + time(s.duration)}</text>
        </view>
      </view>
      <view
        key="spool"
        label="拖动磁带定位，点按翻到歌词面"
        gesture="spool"
        press="stage"
        style={{
          width: wide,
          height: tall,
          borderRadius: 14 * u,
          overflow: "hidden",
          borderWidth: 1,
          borderColor: "#62635E",
        }}
      >
        <canvas
          width={500}
          height={316}
          shapes={drawing}
          style={{ position: "absolute", width: wide, height: tall }}
        />
        <view
          style={{
            position: "absolute",
            left: 35 * u,
            top: 25 * u,
            width: 430 * u,
            height: 218 * u,
            borderRadius: 9 * u,
            overflow: "hidden",
            backgroundColor: "#F1ECD9",
          }}
        >
          <view style={{ ...row, gap: 13 * u, paddingHorizontal: 16 * u, height: 77 * u }}>
            <view
              style={{ ...center, width: 46 * u, height: 46 * u, borderRadius: 4 * u, backgroundColor: ink }}
            >
              <text style={{ color: milk, fontSize: 30 * u, fontWeight: 800 }}>A</text>
            </view>
            <view style={{ flex: 1, minWidth: 0, gap: 4 * u }}>
              <text style={{ fontSize: 22 * u, fontWeight: 700, color: ink }}>
                {s.track?.title ?? "未装入磁带"}
              </text>
              <text style={{ fontSize: Math.max(11, 14 * u), color: "#5A554D" }}>
                {s.track?.artist || "TONEPLY"}
              </text>
            </view>
            <cover size={Math.round(48 * u)} radius={3} />
          </view>
          <view style={{ height: 21 * u, backgroundColor: color }} />
          <view style={{ height: 12 * u, backgroundColor: "#EFB45D" }} />
          <view style={{ height: 44 * u, backgroundColor: "#3C4341" }} />
          <view
            style={{
              ...row,
              justifyContent: "space-between",
              flex: 1,
              paddingTop: 27 * u,
              paddingHorizontal: 16 * u,
            }}
          >
            <text style={{ font: "mono", color: ink, fontWeight: 700, fontSize: Math.max(9, 13 * u) }}>
              TYPE I • NORMAL
            </text>
            <text style={{ font: "mono", color: ink, fontSize: 16 * u, fontWeight: 800 }}>C–60</text>
          </view>
          <view
            style={{
              ...row,
              position: "absolute",
              left: 53 * u,
              top: 76 * u,
              width: 324 * u,
              height: 106 * u,
              borderRadius: 54 * u,
              paddingHorizontal: 5 * u,
              backgroundColor: "#131412",
              borderColor: "#686A61",
              borderWidth: 1,
            }}
          >
            <Reel size={94 * u} progress={1 - fraction} />
            <view style={{ ...center, flex: 1, gap: 6 * u }}>
              <view
                style={{
                  height: 30 * u,
                  width: "84%",
                  borderRadius: 6 * u,
                  overflow: "hidden",
                  backgroundColor: "#423A2C",
                }}
              >
                <view
                  style={{ height: "100%", width: Math.round(94 * u * fraction), backgroundColor: "#978363" }}
                />
              </view>
              <view style={{ ...row, gap: 5 * u }}>
                {Array.from({ length: 11 }, (_, i) => (
                  <view style={{ width: 1, height: (i % 5 ? 4 : 9) * u, backgroundColor: "#CBC6B4" }} />
                ))}
              </view>
            </view>
            <Reel size={94 * u} progress={fraction} />
          </view>
        </view>
      </view>
      <text style={{ color: "#959994", fontSize: 11, letterSpacing: 1.4 }}>拖动磁带定位　·　B 翻面</text>
    </view>
  );
}
