import { Text, View } from "nsh";
import { shortcutHint } from "../shortcuts";
import { useApp } from "../store";
import { c, Icon, Pill, row, textSize, uiFont } from "./kit";

// Only shown when no source is selected. Keep the same local shortcut and
// repository action available on both desktops, after the user's music.
export function LocalActions() {
  const app = useApp();
  const manage = () => !!(app.plugins.list().length || app.plugins.unavailable().length);
  const hint = () => {
    const key = shortcutHint(app.prefs().shortcuts, "search");
    return key ? "按 " + key + " 筛选本机音乐" : "筛选本机音乐";
  };
  return <View testID="home-sources" style={{ ...row, gap: 8, paddingVertical: 4 }}>
    <Icon name="search" size={16} color={c().dim} />
    <Text style={{ ...uiFont, flex: 1, fontSize: textSize(13), color: c().dim }}>
      {hint()}
    </Text>
    <Pill id="install-source" text={manage() ? "管理来源" : "插件仓库"} icon="layers" height={30} font={13}
      bg={c().side} disabled={app.plugins.busy()}
      onPress={() => manage() ? app.go({ page: "settings" }) : app.openRepository()} />
  </View>;
}
