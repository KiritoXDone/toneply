import { Canvas, computed, View } from "nsh";
import type { Track } from "../media";

// Sleeve, reflected light, stage. A filename keeps its palette across imports,
// independent of the random, ephemeral id used to authorize the selection.
const colors = [
  ["#214C4C", "#B7D4BF", "#5C8177"],
  ["#743F36", "#F1B796", "#925C4D"],
  ["#334A65", "#B0C8DB", "#627F9A"],
  ["#614533", "#EBCF9D", "#8E6B4B"],
  ["#404F40", "#CBD2AA", "#79876D"],
  ["#504258", "#D8BFD8", "#80688A"],
  ["#453747", "#F1B7A9", "#8C5D6F"],
] as const;

export function localPalette(track?: Track) {
  if (!track || track.artwork || !track.id.startsWith("local:")) return;
  let key = 0;
  for (const ch of track.title) key = (Math.imul(key, 31) + ch.codePointAt(0)!) >>> 0;
  return colors[key % colors.length];
}

type Palette = typeof colors[number];

export function LocalSleeve(props: { size: number; radius?: number; colors: Palette }) {
  const size = () => props.size;
  const paint = computed(() => "linear-gradient(138deg, " + props.colors[1] + " 0%, " +
    props.colors[2] + " 52%, " + props.colors[0] + " 100%)");
  return (
    <View style={{ width: size(), height: size(), borderRadius: props.radius ?? 9, overflow: "hidden",
      flexShrink: 0, backgroundColor: props.colors[0], backgroundImage: paint(), justifyContent: "center", alignItems: "center" }}>
      <If when={size() >= 100} else={
        <View style={{ width: size() * 0.62, height: size() * 0.62, backgroundColor: "#13171594", borderRadius: size() / 2,
          alignItems: "center", justifyContent: "center", borderWidth: 0.5, borderColor: "#FFFFFF40" }}>
          <View style={{ width: size() * 0.23, height: size() * 0.23, borderRadius: size() / 6, backgroundColor: props.colors[1] }} />
        </View>
      }>
        <Canvas style={{ width: size(), height: size() }} draw={(ctx, { width }) => {
          const [ink, light] = props.colors;
          const x = width * 0.66, y = width * 0.54, r = width * 0.485;
          function circle(ratio: number) {
            ctx.beginPath();
            ctx.arc(x, y, r * ratio, 0, Math.PI * 2);
          }
          const reflection = ctx.createConicGradient(-1.8, x, y);
          [ink, "#161C20", ink, "#151719", ink, "#121518", ink].forEach((color, i) =>
            reflection.addColorStop(i / 6, color));
          circle(1);
          ctx.fillStyle = reflection;
          ctx.fill();
          ctx.lineWidth = Math.max(0.48, width / 640);
          for (let i = 0; i < 46; i++) {
            circle(0.976 - i * 0.0138);
            ctx.strokeStyle = i % 11 === 0 ? "#FDF9EF52" : "#EBEFDD1E";
            ctx.stroke();
          }
          circle(0.302);
          ctx.fillStyle = light;
          ctx.fill();
          circle(0.271);
          ctx.strokeStyle = "#0C1B2157";
          ctx.stroke();
          circle(0.05);
          ctx.fillStyle = ink;
          ctx.fill();
          circle(0.019);
          ctx.fillStyle = "#F7F2E6";
          ctx.fill();
        }} />
      </If>
    </View>
  );
}
