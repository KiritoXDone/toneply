// NSH headless reports progress only on seek and end. Ask its backend to
// deliver one tick, leaving the production seek guard and state machine intact.
import { effect, mount, type AudioPlayer } from "nsh";
import { Shell } from "../src/Desktop";
import { Toneply } from "../src/store";

function PlaybackTick() {
  const app = new Toneply(), p = app.player;
  const engine = p as unknown as { player?: AudioPlayer };
  effect(() => {
    if (p.phase() !== "waiting" || !p.intended()) return;
    const player = engine.player;
    if (!player) return;
    const at = p.position();
    const timer = setTimeout(() => {
      if (engine.player === player && player.state === "playing") player.seek(at + .25);
    }, 250);
    return () => clearTimeout(timer);
  });
  return <Shell app={app} />;
}

mount(PlaybackTick);
