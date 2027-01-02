import { PlayerBar } from "./ui/controls";
import { cleanup, computed, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import { applicationServices, windowKeys } from "./system";
import { linux, mainCaptionHeight, singleWindow, windows } from "./desktopPlatform";
import { OtherWindows } from "./ui/windows";
import { services, Toneply, useApp } from "./store";
import { Sidebar, TopBar } from "./ui/navigation";
import { accentPalette, colors, c, isDark, uiFont } from "./ui/kit";
import { GtkControlBackground, ThemeCaption } from "./ui/stageCaption";
import { compactPane, measureFrame } from "./ui/frame";
import { CompactSidebar } from "./ui/windowsNavigation";
import { PluginConfirmation, WindowsSettings } from "./ui/settings";
import { Feedback } from "./ui/feedback";
import { Slot } from "./themes/render";
import { observeMeters } from "./themes/screen";
import { ThemeStudio, PreviewRail } from "./ui/themes";
import { SourcePromptDialog, SourcesPanel } from "./ui/sources";
import { shortcutFor } from "./shortcuts";

function TrustedSettings() {
  return <>
    <View style={{ flex: 1, flexDirection: "row" }}>
      <If when={compactPane()} else={<Sidebar />}><CompactSidebar /></If>
      <View testID={singleWindow ? "win-page" : undefined} style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
        <TopBar />
        <WindowsSettings />
      </View>
    </View>
    <PlayerBar />
  </>;
}

function TrustedSources() {
  return <>
    <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
      <If when={compactPane()} else={<Sidebar />}><CompactSidebar /></If>
      <View testID={singleWindow ? "win-page" : undefined} style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
        <TopBar />
        <SourcesPanel />
      </View>
    </View>
    <PlayerBar />
  </>;
}

function Main(props: { themesReady: boolean; caption?: "light" | "dark" | "unknown" }) {
  const app = useApp();
  const keyUp = windowKeys(app);
  return (
    <View testID="main-content" captureKeys={shortcutFor(app.prefs().shortcuts, "playPause") === "space" ? ["space"] : "none"} onKeyUp={keyUp}
      onLayout={singleWindow ? ({ bounds }) => measureFrame(bounds.size) : undefined}
      style={{ ...uiFont, flex: 1, backgroundColor: c().paper }}
      onFileDragEnter={() => app.dragOver.set(true)}
      onFileDragLeave={() => app.dragOver.set(false)}
      onFileDrop={e => void app.openSelection(e.uris, e.links, "drop")}>
      <If when={app.ready() && props.themesReady && !app.suspended()}>
        <If when={singleWindow && app.settings()} else={
          <If when={app.sources.visible()} else={<Slot name="shell" />}><TrustedSources /></If>
        }><TrustedSettings /></If>
        <If when={app.queueOpen()}><Slot name="queue" /></If>
        <Feedback />
        <If when={app.themes.preview() && !app.themes.panel()}><PreviewRail /></If>
        <If when={app.themes.panel()}><ThemeStudio /></If>
        <If when={app.sources.visible() && !!app.sources.prompt()}><SourcePromptDialog /></If>
        <If when={linux}><GtkControlBackground /></If>
        <If when={props.caption}><ThemeCaption tone={props.caption!} /></If>
      </If>
      <If when={singleWindow && app.pluginPrompt()}><PluginConfirmation /></If>
    </View>
  );
}

export function Desktop() {
  return <Shell app={new Toneply()} />;
}

export function Shell(props: { app: Toneply }) {
  const app = props.app;
  const quit = applicationServices(app);
  observeMeters(app);
  const palette = computed(() => accentPalette(app.themes.active().accent));
  const themesReady = signal(false);
  const caption = computed(() => windows ? app.themes.captionOverride(isDark()) : undefined);
  void app.themes.start().then(() => themesReady.set(true));
  const closeMini = () => singleWindow ? void quit() : app.mini.set(false);
  function mainChange({ open }: { open: boolean }) {
    if (open) app.openMain();
    else if (singleWindow && app.main() && !app.mini()) void quit();
    else app.closeMain();
  }
  cleanup(() => app.dispose());
  return (
    <services.Provider value={app}>
      <colors.Provider value={palette}>
      <Window id="main" open={app.main()} onOpenChange={mainChange}
        onFocusChange={({ focused }) => { if (!focused) app.cancelSpace(); }}
        onModeChange={({ minimized }) => app.minimized.set(minimized)}
        title="Toneply" titleBar={{ style: "hidden", height: mainCaptionHeight,
          controls: windows && (app.themes.customCaption() || caption()) ? "app" : "system" }}
        defaultSize={{ width: 1230, height: 798 }} minSize={singleWindow ? { width: 760, height: 540 } : { width: 920, height: 620 }} restoreBounds>
        <Main themesReady={themesReady()} caption={caption()} />
      </Window>
      <OtherWindows onCloseMini={closeMini} mini={<Slot name="mini" onClose={closeMini} />}
        floating={<Slot name="desktopLyrics" />} />
      </colors.Provider>
    </services.Provider>
  );
}
