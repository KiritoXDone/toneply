import { Image, Text, View, type ViewRef } from "nsh";
import ink from "../../assets/toneply.svg";
import ivory from "../../assets/toneply-ivory.svg";
import vermilion from "../../assets/toneply-vermilion.svg";
import { linux, windows } from "../desktopPlatform";
import type { AppIcon } from "../library";
import { useApp } from "../store";
import { c, focusRing, hoverFill, Icon, isDark, row, textSize } from "./kit";

export const iconSetting = linux ? "侧栏徽标" : windows ? "侧栏图标" : "应用图标";
const appMarks = { ink, ivory, vermilion };
const variants: readonly AppIcon[] = ["ink", "ivory", "vermilion"];
const names = { ink: "墨黑", ivory: "米白", vermilion: "朱红" };

export function AppMark(props: { value: AppIcon; id?: string; size?: number }) {
  // Each SVG has a 34/512 transparent inset. Give only the two low-contrast
  // combinations a hairline behind the tile, leaving the actual mark intact.
  const size = () => props.size ?? 35;
  return <View style={{ width: size(), height: size(), alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
    <If when={props.value === (isDark() ? "ink" : "ivory")}>
      <View style={{ position: "absolute", width: size() * 0.9, height: size() * 0.9, borderRadius: size() * 8 / 35, backgroundColor: c().line }} />
    </If>
    <Image testID={props.id} src={appMarks[props.value]} style={{ width: size(), height: size() }} />
  </View>;
}

export function IconChoices() {
  const app = useApp();
  const buttons: Partial<Record<AppIcon, ViewRef>> = {};
  function choose(value: AppIcon) {
    app.change({ appIcon: value });
    buttons[value]?.focus();
  }
  function option(value: AppIcon) {
    const selected = () => app.prefs().appIcon === value;
    return <View role="radio" accessible focusable accessibilityLabel={names[value]}
      testID={"icon-" + value} ref={node => { buttons[value] = node; }}
      accessibilityState={{ checked: selected() }} onPress={() => choose(value)}
      class={focusRing() + " " + hoverFill()}
      captureKeys={["left", "right", "up", "down"]} onKeyDown={event => {
        const key = event.key.startsWith("Arrow") ? event.key : event.code;
        const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : key === "ArrowRight" || key === "ArrowDown" ? 1 : 0;
        if (step) choose(variants[(variants.indexOf(value) + step + variants.length) % variants.length]);
      }}
      style={{ width: 67, paddingVertical: 5, gap: 2, alignItems: "center", borderRadius: 10, cursor: "pointer",
        backgroundColor: selected() ? c().glow : c().card, borderWidth: 1,
        borderColor: selected() ? c().accent : c().rule }}>
      <AppMark value={value} />
      <Text style={{ fontSize: textSize(12), fontWeight: selected() ? 600 : 500, color: selected() ? c().accent : c().text }}>
        {names[value]}
      </Text>
      <If when={selected()}>
        <View style={{ position: "absolute", top: 4, right: 4, pointerEvents: "none" }}>
          <Icon name="check" size={11} weight={2.6} color={c().accent} />
        </View>
      </If>
    </View>;
  }
  return <View role="radiogroup" accessibilityLabel={iconSetting} style={{ ...row, gap: 7 }}>
    {option("ink")}{option("ivory")}{option("vermilion")}
  </View>;
}
