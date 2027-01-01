import { Canvas, type CanvasRenderingContext2D } from "nsh";

function afterglow(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const dusk = ctx.createLinearGradient(0, 0, width, height);
  dusk.addColorStop(0, "#2C2019"); dusk.addColorStop(0.72, "#181310"); dusk.addColorStop(1, "#140F0D");
  ctx.fillStyle = dusk; ctx.fillRect(0, 0, width, height);
  const u = Math.min(width / 160, height / 100);
  ctx.translate((width - 160 * u) / 2, (height - 100 * u) / 2);
  const bar = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.roundRect(x * u, y * u, w * u, h * u, 1.4 * u); ctx.fill();
  };
  bar(32, 28, 65, 4, "#917E71");
  ctx.fillStyle = "#F28C48"; ctx.fillRect(22 * u, 42 * u, 2, 16 * u);
  bar(32, 47, 44, 6, "#F7EFE6"); bar(80, 47, 23, 6, "#F28C48"); bar(107, 47, 30, 6, "#9F8E81");
  bar(32, 68, 82, 4, "#7D7067");
}

// The gallery is drawn by the host. Browsing a package never runs its code or
// fetches an image supplied by the author.
function paint(ctx: CanvasRenderingContext2D, id: string, accent?: string) {
  const circle = (x: number, y: number, r: number, fill: string) => {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill();
  };
  const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = fill; ctx.fill();
  };
  const line = (x: number, y: number, x2: number, y2: number, color: string, w = 1) => {
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2);
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke();
  };
  if (id === "needle") {
    const paper = ctx.createLinearGradient(0, 0, 240, 120);
    paper.addColorStop(0, "#F3E4CC"); paper.addColorStop(1, "#D4BA9D");
    ctx.fillStyle = paper; ctx.fillRect(-50, 0, 340, 120);
    circle(107, 66, 54, "#46281232");
    const gloss = ctx.createConicGradient(-1.7, 106, 61);
    ["#181713", "#56514B", "#151514", "#2D2A25", "#11100F", "#534F48", "#151413", "#181713"]
      .forEach((color, i) => gloss.addColorStop(i / 7, color));
    ctx.beginPath(); ctx.arc(106, 61, 53, 0, Math.PI * 2); ctx.fillStyle = gloss; ctx.fill();
    for (let i = 0; i < 19; i++) {
      ctx.beginPath(); ctx.arc(106, 61, 50 - i * 1.6, 0, Math.PI * 2);
      ctx.lineWidth = i % 5 ? 0.45 : 0.85; ctx.strokeStyle = "#EBDCCE38"; ctx.stroke();
    }
    circle(106, 61, 17, accent || "#E45633");
    circle(106, 61, 5, "#F6EBDA"); circle(106, 61, 2, "#292622");
    circle(181, 30, 11, "#9E8877"); circle(181, 29, 9, "#413C35"); circle(181, 29, 6.5, "#E4D7C8");
    ctx.lineCap = "round";
    for (const [w, color] of [[4, "#4E453B"], [2, "#F3EEE9"]] as const) {
      line(181, 29, 170, 76, color, w); line(170, 76, 152, 86, color, w);
    }
    line(155, 84, 145, 90, "#272723", 7);
    return;
  }
  if (id === "tape") {
    ctx.fillStyle = "#D6D4C9"; ctx.fillRect(-50, 0, 340, 120);
    for (let i = 0; i < 26; i++) line(-50, i * 5, 290, i * 5, "#A49F9133", 0.6);
    box(45, 18, 152, 94, 6, "#322E2447");
    box(44, 13, 152, 94, 6, "#282927");
    box(54, 21, 132, 65, 3, "#F4EDD7");
    box(54, 42, 132, 10, 0, accent || "#E45C2F");
    box(54, 52, 132, 5, 0, "#F0B54B"); box(54, 57, 132, 9, 0, "#41514B");
    box(60, 26, 12, 12, 2, "#242521");
    ctx.font = "bold 9px sans-serif"; ctx.fillStyle = "#FBF7ED"; ctx.fillText("A", 63, 35);
    line(78, 31, 163, 31, "#858273", 0.8); line(78, 35, 140, 35, "#B3AA95", 0.7);
    box(70, 43, 100, 31, 16, "#121411");
    box(103, 53, 34, 10, 2, "#4A4337"); box(103, 53, 16, 10, 2, "#917858");
    for (const x of [86, 154]) {
      circle(x, 58.5, 12.5, "#323532"); circle(x, 58.5, 8, "#F5EFDF"); circle(x, 58.5, 5.5, "#1B1D1B");
      for (let i = 0; i < 6; i++) {
        const a = i * Math.PI / 3;
        circle(x + 5.2 * Math.cos(a), 58.5 + 5.2 * Math.sin(a), 1.2, "#F5EFDF");
      }
    }
    for (const x of [49, 191]) for (const y of [18, 102]) circle(x, y, 1.7, "#99988E");
    box(68, 91, 104, 16, 3, "#3F413D");
    for (const x of [79, 100, 140, 161]) circle(x, 99, 3.1, "#161815");
    return;
  }
  if (id === "waterline") {
    const sea = ctx.createLinearGradient(0, 0, 0, 120);
    sea.addColorStop(0, "#0A1A1F"); sea.addColorStop(0.63, "#11434A"); sea.addColorStop(1, "#06151A");
    ctx.fillStyle = sea; ctx.fillRect(0, 0, 240, 120);
    const light = accent || "#44EBCB";
    for (let i = 0; i < 55; i++) {
      const x = 12 + i * 4, wave = Math.sin(i * 0.27) * 0.38 + Math.sin(i * 1.41) * 0.25;
      const size = (1 - Math.abs(i - 27) / 29) * (31 + wave * 44);
      line(x, 71, x, 70 - size, light + (i < 31 ? "F0" : "53"), 2);
      line(x, 74, x, 74 + size * 0.48, light + "27", 2);
    }
    line(10, 72, 230, 72, "#508688"); line(10, 72, 133, 72, light, 1.5); circle(133, 72, 3, light);
    for (let i = 0; i < 37; i++) line(12 + i * 6, 98, 12 + i * 6, i % 6 ? 100 : 104, "#69A6A5");
    return;
  }
  let stamp = 0;
  for (const ch of id) stamp = (stamp * 31 + ch.charCodeAt(0)) >>> 0;
  const [dark, light] = [
    ["#59425B", "#F0BCD2"], ["#495B44", "#DBE9B6"], ["#3A4D6A", "#A7D2EA"], ["#784935", "#F3C28C"],
  ][stamp % 4];
  ctx.fillStyle = dark; ctx.fillRect(0, 0, 240, 120);
  for (let i = 0; i < 15; i++) {
    const x = 36 + i * 12, h = 22 + Math.abs(Math.sin((i + stamp % 21) / 3)) * 60;
    box(x - 4, 60 - h / 2, 8, h, 4, light + (i % 3 ? "B0" : "F0"));
  }
}

export function ThemeArt(p: { id: string; accent?: string; height: number }) {
  return <Canvas style={{ width: "100%", height: p.height, pointerEvents: "none" }} draw={(ctx, size) => {
    if (p.id === "afterglow") return afterglow(ctx, size.width, size.height);
    // Preserve the round record and hubs in short windows.
    const scale = size.height / 120;
    if (p.id === "needle" || p.id === "tape") {
      ctx.translate(size.width / 2 - scale * 120, 0);
      ctx.scale(scale, scale);
    } else ctx.scale(size.width / 240, scale);
    paint(ctx, p.id, p.accent);
  }} />;
}
