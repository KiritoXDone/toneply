import { cleanup, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { firstPlay, type Track } from "../src/media";
import { services, Toneply } from "../src/store";
import { Cover } from "../src/ui/kit";

// Observe the view's subscription separately from LocalSession's cache tests.
function CoverLease() {
  const app = new Toneply();
  cleanup(() => app.dispose());
  const track = signal<Track>({ ...firstPlay, id: "local:a", artwork: undefined });
  const events: string[] = [], report = signal("");
  function record(change: string) {
    events.push(change);
    // The subscription runs inside Cover's effect. Publish the complete
    // mount or replacement after the effect finishes.
    queueMicrotask(() => report.set(events.join(" ")));
  }
  app.files.watchCover = id => {
    record("+" + id);
    return () => record("-" + id);
  };
  return <services.Provider value={app}>
    <Window id="main" title="Cover">
      <View>
        <Cover track={track()} size={56} />
        <Text>{report()}</Text>
        <Text testID="tags" onPress={() => track.set({ ...track(), title: "新标题", artwork: "stub" })}>读取内嵌图</Text>
        <Text testID="next" onPress={() => track.set({ ...track(), id: "local:b" })}>换行</Text>
        <Text testID="demo" onPress={() => track.set(firstPlay)}>回到示例</Text>
      </View>
    </Window>
  </services.Provider>;
}

mount(CoverLease);
