import { Stage } from "./ui/stage";
import { PlayerBar } from "./ui/controls";
import { cleanup, View } from "nsh";
import { Window } from "nsh/desktop";
import { applicationServices, windowKeys } from "./system";
import { mainCaptionHeight, windows } from "./desktopPlatform";
import { OtherWindows } from "./ui/windows";
import { services, Toneply, useApp } from "./store";
import { Sidebar, TopBar } from "./ui/navigation";
import { Content } from "./ui/library";
import { c } from "./ui/kit";
import { compactPane, measureFrame } from "./ui/frame";
import { CompactSidebar } from "./ui/windowsNavigation";
import { PluginConfirmation, WindowsSettings } from "./ui/settings";
import { Feedback } from "./ui/feedback";
import { QueueDrawer } from "./ui/queue";

function LibraryWindow() {
  const app = useApp();
  return <>
    <View style={{ flex: 1, flexDirection: "row" }}>
      <If when={compactPane()} else={<Sidebar />}><CompactSidebar /></If>
      <View testID={windows ? "win-page" : undefined} style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
        <TopBar />
        <If when={windows && app.settings()} else={<Content />}><WindowsSettings /></If>
      </View>
    </View>
    <PlayerBar />
  </>;
}

function Main() {
  const app = useApp();
  const keyUp = windowKeys(app);
  return (
    <View testID="main-content" captureKeys={["space"]} onKeyUp={keyUp}
      onLayout={windows ? ({ bounds }) => measureFrame(bounds.size) : undefined}
      style={{ flex: 1, backgroundColor: c().paper }}
      onFileDragEnter={() => app.dragOver.set(true)}
      onFileDragLeave={() => app.dragOver.set(false)}
      onFileDrop={e => void app.openSelection(e.uris, e.links, "drop")}>
      <If when={app.ready() && !app.suspended()}>
        <If when={app.immersive()} else={<LibraryWindow />}><Stage /></If>
        <If when={app.queueOpen()}><QueueDrawer /></If>
        <Feedback />
      </If>
      <If when={windows && app.pluginPrompt()}><PluginConfirmation /></If>
    </View>
  );
}

export function Desktop() {
  return <Shell app={new Toneply()} />;
}

export function Shell(props: { app: Toneply }) {
  const app = props.app;
  const quit = applicationServices(app);
  function mainChange({ open }: { open: boolean }) {
    if (open) app.openMain();
    else if (windows && app.main() && !app.mini()) void quit();
    else app.closeMain();
  }
  cleanup(() => app.dispose());
  return (
    <services.Provider value={app}>
      <Window id="main" open={app.main()} onOpenChange={mainChange}
        onFocusChange={({ focused }) => { if (!focused) app.cancelSpace(); }}
        onModeChange={({ minimized }) => app.minimized.set(minimized)}
        title="Toneply" titleBar={{ style: "hidden", height: mainCaptionHeight,
          controls: windows && app.immersive() ? "app" : "system" }}
        defaultSize={{ width: 1230, height: 798 }} minSize={windows ? { width: 760, height: 540 } : { width: 920, height: 620 }} restoreBounds>
        <Main />
      </Window>
      <OtherWindows onCloseMini={() => windows ? void quit() : app.mini.set(false)} />
    </services.Provider>
  );
}
