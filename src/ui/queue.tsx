import { cleanup, computed, List, reduceMotion, signal, Text, View, type ListRef } from "nsh";
import { activeIndex, keepCurrent, move, replace, type Entry } from "../queue";
import { mainToolbarHeight, singleWindow } from "../desktopPlatform";
import { clock } from "../media";
import { confirm, useApp } from "../store";
import { CatalogAction } from "./controls";
import { c, center, Cover, ellipsis, Empty, focusRing, Icon, IconButton, nums, Pill, row, Spacer, spread, textSize, uiFont, width } from "./kit";

type DragData = { type: string; key: number };
function keyOf(value: unknown) {
  const item = value as Partial<DragData> | undefined;
  return item?.type === "queue-entry" && typeof item.key === "number" ? item.key : -1;
}

function QueueRow(props: { item: Entry; index: number }) {
  const app = useApp(), p = app.player;
  const hover = signal(false);
  const insertion = signal<"before" | "after" | undefined>();
  const active = () => p.queue().current === props.item.key;
  const item = () => props.item.track;
  const catalog = computed(() => app.plugins.browseOnly(item()));
  const last = () => props.index === p.queue().entries.length - 1;
  const shift = (amount: number) => p.setQueue(move(p.queue(), props.index, props.index + amount));
  const canDrop = (value: unknown) => {
    const key = keyOf(value);
    return key !== props.item.key && p.queue().entries.some(e => e.key === key);
  };
  return (
    <View style={{ ...row, gap: 9, height: 58, paddingHorizontal: 8, borderRadius: 9,
      backgroundColor: active() ? c().glow : hover() ? c().hover : "transparent" }}
      onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)}
      onContextMenu={() => app.songMenu(item())} canDrop={canDrop}
      onDragOver={e => insertion.set(e.y < e.height / 2 ? "before" : "after")}
      onDragLeave={() => insertion.set(undefined)}
      onDrop={e => {
        insertion.set(undefined);
        const source = p.queue().entries.findIndex(entry => entry.key === keyOf(e.value));
        if (source < 0 || source === props.index) return;
        const at = props.index + (e.y < e.height / 2 ? 0 : 1);
        p.setQueue(move(p.queue(), source, at > source ? at - 1 : at));
      }}>
      <If when={insertion()}>
        <View style={{ position: "absolute", left: 4, right: 4, top: insertion() === "before" ? 0 : 56,
          height: 2, backgroundColor: c().accent, pointerEvents: "none" }} />
      </If>
      <View testID={"drag-" + props.index} style={{ ...center, width: 17, height: 42, cursor: "grab" }}
        dragValue={{ type: "queue-entry", key: props.item.key }}
        dragPreview={<View style={{ ...row, borderRadius: 8, gap: 7, backgroundColor: c().bubble, maxWidth: 230, padding: 9 }}>
          <Text style={{ ...uiFont, ...ellipsis, color: c().bubbleText, fontSize: 13 }}>{item().title}</Text>
        </View>}>
        <Icon name="list" size={13} color={c().hint} />
      </View>
      <View testID={"entry-" + props.index} role={catalog() ? "text" : "button"} focusable={!catalog()}
        accessibilityLabel={(catalog() ? "仅浏览 " : "") + item().title}
        onPress={() => { if (!catalog()) p.choose(props.item.key); }} class={catalog() ? "" : focusRing()}
        style={{ ...row, flex: 1, minWidth: 0, gap: 10, borderRadius: 7, cursor: catalog() ? "default" : "pointer" }}>
        <Cover size={40} track={item()} radius={6} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ ...uiFont, ...ellipsis, color: active() ? c().accent : c().ink, fontSize: 14, fontWeight: 600 }}>{item().title}</Text>
          <Text style={{ ...uiFont, ...ellipsis, color: c().dim, fontSize: textSize(12) }}>{item().artist}</Text>
        </View>
      </View>
      <If when={hover()} else={
        <If when={!catalog()}>
          <View style={{ ...row, gap: 12 }}>
            <If when={active()}><Icon name={p.playing() ? "volume" : "pause"} size={14} color={c().accent} /></If>
            <Text style={{ ...uiFont, ...nums, color: c().dim, fontSize: textSize(12) }}>{item().duration ? clock(item().duration) : ""}</Text>
          </View>
        </If>
      }>
        <View style={{ ...row }}>
          <IconButton name="up" label="上移" box={24} size={14} id={"raise-" + props.index} disabled={props.index === 0}
            onPress={() => shift(-1)} />
          <IconButton name="down" label="下移" box={24} size={14} id={"lower-" + props.index} disabled={last()}
            onPress={() => shift(1)} />
        </View>
      </If>
      <If when={catalog()}>
        <CatalogAction id={"entry-" + props.index} track={item()} />
      </If>
      <IconButton name="close" id={"remove-" + props.index} label="从队列移除" box={25} size={14}
        color={c().dim} onPress={() => p.remove(props.item.key)} />
    </View>
  );
}

export function QueueDrawer() {
  const app = useApp(), p = app.player, q = p.queue;
  let ref: ListRef | undefined;
  function locate(animate = true) {
    const index = activeIndex(q());
    if (index >= 0) ref?.scrollToIndex({ index, animated: animate && !reduceMotion(), viewPosition: 0.38 });
  }
  queueMicrotask(() => locate(false));
  cleanup(() => { ref = undefined; });
  const more = () => void app.menu([
    { label: "只保留当前歌曲", disabled: q().entries.length < 2, onSelect: () => p.setQueue(keepCurrent(q())) },
    { label: "将队列保存为歌单…", disabled: !q().entries.some(t => !t.track.id.startsWith("local:")),
      onSelect: () => void app.playlist(undefined, q().entries.map(t => t.track)) },
    { type: "separator" },
    { label: "清空播放队列", destructive: true, disabled: !q().entries.length, onSelect: async () => {
      if (await confirm("清空播放队列？", "当前播放会停止，歌单和原始文件会保留。", "清空")) {
        p.setQueue(replace(q(), []));
      }
    } },
  ]);
  return (
    <View style={{ ...spread, top: singleWindow ? mainToolbarHeight : 0, zIndex: 25 }}>
      <View focusable={false} onPress={() => app.queueOpen.set(false)} style={{ ...spread, backgroundColor: "#0B0D101F" }} />
      <View testID="queue-drawer" style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: width() < 1030 ? 385 : 416,
        backgroundColor: c().surface, boxShadow: "-12px 0 40px #12120E1F", borderLeftColor: c().rule, borderLeftWidth: 1 }}>
        <View style={{ ...row, height: 68, paddingHorizontal: 22, gap: 10 }}>
          <Text role="header" style={{ ...uiFont, fontSize: 21, color: c().ink, fontWeight: 700 }}>播放队列</Text>
          <Text style={{ ...uiFont, ...nums, fontSize: 14, color: c().hint }}>{q().entries.length}</Text>
          <Spacer />
          <IconButton id="close-queue" name="close" label="关闭队列" onPress={() => app.queueOpen.set(false)} />
        </View>
        <View style={{ ...row, gap: 5, paddingHorizontal: 18, paddingBottom: 13, borderBottomWidth: 1, borderBottomColor: c().rule }}>
          <IconButton id="queue-shuffle" name="shuffle" label="随机播放" selected={q().shuffle} onPress={() => app.shuffle()} />
          <IconButton id="queue-repeat" name={q().repeat === "one" ? "repeat1" : "repeat"} selected={q().repeat !== "off"}
            label={{ off: "顺序播放", all: "列表循环", one: "单曲循环" }[q().repeat]} onPress={() => app.cycle()} />
          <Text style={{ ...uiFont, color: c().dim, fontSize: 12 }}>{{ off: "顺序播放", all: "列表循环", one: "单曲循环" }[q().repeat]}</Text>
          <Spacer />
          <Pill text="定位当前" id="find-playing" height={29} font={12} disabled={!q().entries.length} onPress={locate} />
          <IconButton id="queue-more" name="more" label="管理队列" onPress={more} />
        </View>
        <List ref={node => { ref = node; }} each={q().entries} keyExtractor={item => String(item.key)}
          style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 13, paddingTop: 9, paddingBottom: 17 }} estimatedItemSize={58}
          empty={<Empty title="队列为空" text="从歌单中选择歌曲，或打开本机音乐。" icon="queue" />}>
          {(item, index) => <QueueRow item={item()} index={index()} />}
        </List>
      </View>
    </View>
  );
}
