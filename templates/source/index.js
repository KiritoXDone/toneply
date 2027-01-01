(() => {
  // 每个音源实例各有一个闭包。以下曲目、专辑、节目、听众和设备均为虚构示例。
  const source = "island";
  const demo = name => name + " · 示例";
  const tracks = new Map();
  const catalog = [];
  const contents = new Map();

  function collection(kind, id, title, subtitle, rows) {
    const list = { source, kind, id, title, subtitle, count: rows.length };
    catalog.push(list);
    contents.set(list, rows);
    return list;
  }

  function release(albumID, album, artistID, artist, entries) {
    const rows = entries.map(([number, name]) => {
      const track = {
        id: source + ":" + number, title: demo(name), duration: 66.5,
        albumID, album: demo(album), artistID, artist: demo(artist)
      };
      tracks.set(track.id, track);
      return track;
    });
    collection("album", albumID, demo(album), demo(artist), rows);
    collection("artist", artistID, demo(artist), demo(album), rows);
    return rows;
  }

  const dawn = release(201, "浅滩邮局", 301, "浮标小队", [
    [1, "第一班渡轮"], [2, "晴雨仪"], [3, "蓝色邮戳"]
  ]);
  const dusk = release(202, "灯塔值班簿", 302, "雾笛二号", [
    [4, "岛屿慢车"], [5, "等一座桥亮灯"], [6, "午夜潮位"]
  ]);
  const episodes = release(203, "岛民手记", 303, "岛屿编辑部", [
    [7, "第 1 期 · 码头修伞人"], [8, "第 2 期 · 守灯的夜晚"]
  ]);
  const picks = [
    collection("playlist", 101, demo("晨光码头"), demo("晨光"), dawn),
    collection("playlist", 102, demo("暮色航线"), demo("暮色"), dusk)
  ];
  const charts = [
    collection("playlist", 103, demo("岛屿试听榜"), demo("离线编排"), [dusk[1], dawn[0], dawn[2], dusk[2]])
  ];
  const albums = catalog.filter(row => row.kind === "album");
  const byID = (kind, id) => catalog.find(row => row.kind === kind && String(row.id) === id);
  const matches = (text, keyword) => text.toLowerCase().includes(keyword.trim().toLowerCase());
  const slice = (rows, offset, limit) => rows.slice(offset, offset + limit);
  function label(text, max) {
    if (typeof text !== "string" || text.length > max) return "";
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text)) return "";
    return text.trim();
  }
  function page(rows, offset) {
    const part = slice(rows, offset, 3);
    return { rows: part, more: offset + part.length < rows.length };
  }

  // 每个内联时间点都是歌曲中的绝对时间。器乐试听上的文字仅演示逐字高亮与翻译。
  const captions = {
    lrc: [
      "[00:00.00]岛屿配文 · 示例",
      "[00:06.00]<00:06.00>船<00:07.00>票<00:08.00>折<00:09.00>成<00:10.00>帆<00:12.00>",
      "[00:23.00]<00:23.00>漂<00:24.00>过<00:25.00>小<00:26.00>小<00:27.00>的<00:28.00>港<00:30.00>",
      "[00:46.00]<00:46.00>灯<00:47.00>光<00:48.00>在<00:49.00>岸<00:50.00>上<00:51.00>等<00:54.00>"
    ].join("\n"),
    translation: [
      "[00:00.00]Island captions · Demo",
      "[00:06.00]A ticket folds into a sail.",
      "[00:23.00]It drifts across a tiny harbor.",
      "[00:46.00]Lights wait on the shore."
    ].join("\n")
  };

  let signedIn = false;
  const profile = { name: demo("海风听众"), bio: "离线模拟账户", membership: "模拟会员 · 示例" };
  const settings = { mood: "dawn" };
  const liked = new Set(), saved = new Set(), followed = new Set(), subscriptions = new Set();
  const history = new Set();
  function toggle(set, item, on) {
    if (!item || typeof on !== "boolean") return;
    if (on) set.add(item);
    else set.delete(item);
  }

  // 目录集合用数字 ID。收藏后用字符串 ID 读云歌单，只有自己创建的歌单允许编辑。
  const owned = new Map();
  let nextList = 1;
  function summary({ id, title, rows }) {
    return { id, title, count: rows.length, owned: true };
  }
  function create(title, rows = []) {
    const id = "demo-list-" + nextList++;
    const list = { id, title, rows };
    owned.set(id, list);
    return summary(list);
  }
  create(demo("去海边的路上"), [dawn[1], dusk[0]]);
  const savedLists = () => [...saved].filter(item => item.kind === "playlist");

  const show = { id: "demo-journal", title: demo("岛民手记"), subtitle: demo("两期播客试听") };
  const stations = [
    { id: "demo-pier", title: demo("晨间码头"), subtitle: demo("清晨选曲") },
    { id: "demo-beacon", title: demo("夜航灯塔"), subtitle: demo("傍晚选曲") }
  ];
  const cursors = new Map();
  function next(channel, rows) {
    const index = cursors.get(channel) ?? 0;
    cursors.set(channel, (index + 1) % rows.length);
    return [rows[index]];
  }

  const threads = new Map();
  let nextComment = 1;
  function comment(author, text) {
    return { id: "demo-note-" + nextComment++, author, text, likes: 0, liked: false };
  }
  for (const id of tracks.keys()) {
    threads.set(id, [comment(demo("码头听众"), "示例留言，试试给这段试听点个赞。")]);
  }

  // 各设备独立记住曲目、秒数和音量。没有计时器，也不会实际控制播放硬件。
  const devices = [
    { id: "demo-desk", name: demo("书桌音箱") },
    { id: "demo-cabin", name: demo("小屋音箱") }
  ];
  const remotes = new Map(devices.map(({ id }) => [id, {
    title: dawn[0].title, playing: false, position: 0, duration: dawn[0].duration, volume: 50
  }]));
  let active = devices[0].id;
  const remote = () => remotes.get(active);
  const clamp = (value, max) => Math.max(0, Math.min(value, max));

  // 公开操作可以在未登录时调用。目录查询直接返回数组，分页操作返回 { rows, more }。
  const publicActions = {
    home({ page }) {
      if (page === "shelf") {
        const sections = [{ title: demo("专辑巡游"), lists: albums }];
        if (signedIn && followed.size) sections.push({ title: demo("已关注的音乐人"), lists: [...followed] });
        const favorites = episodes.filter(track => liked.has(track));
        if (signedIn && favorites.length) sections.push({ title: demo("喜欢的节目"), tracks: favorites });
        return { title: "岛上唱片架", sections };
      }
      return { title: "码头推荐", sections: [
        { title: demo("本期试听"), tracks: settings.mood === "dusk" ? dusk : dawn },
        { title: demo("岛屿歌单"), lists: picks }
      ] };
    },
    charts() { return charts; },
    recommendations({ limit, category }) {
      const rows = !category || category === "全部" ? picks : picks.filter(row => matches(row.subtitle, category));
      return rows.slice(0, limit);
    },
    songs({ list }) {
      if (list.source !== source) return [];
      const ref = catalog.find(row => row.kind === list.kind && row.id === list.id);
      return contents.get(ref) ?? [];
    },
    suggest({ keyword }) {
      const names = [...tracks.values(), ...catalog].map(row => row.title);
      return names.filter(name => matches(name, keyword)).slice(0, 6);
    },
    searchSongs({ keyword, offset, limit }) {
      const rows = [...tracks.values()].filter(row => matches([row.title, row.artist, row.album].join(" "), keyword));
      return slice(rows, offset, limit);
    },
    searchCollections({ keyword, kind, offset, limit }) {
      const rows = catalog.filter(row => row.kind === kind && matches(row.title + " " + row.subtitle, keyword));
      return slice(rows, offset, limit);
    },
    song({ id }) {
      if (Number.isSafeInteger(id)) return tracks.get(source + ":" + id);
    },
    stream({ track, quality }) {
      if (!tracks.has(track.id)) return;
      // 两个演示档共用同一份随包 MP3，切换只改变返回的档位标识。
      return { url: "toneply:sample", quality: quality === "demo-b" ? "demo-b" : "demo-a", format: "mp3" };
    },
    lyrics({ track }) { if (tracks.has(track.id)) return captions; },
    profile() { return signedIn ? profile : null; },
    signIn() { signedIn = true; return profile; },
    settings() { return settings; },
    setSetting({ key, value }) {
      if (key === "mood" && (value === "dawn" || value === "dusk")) settings.mood = value;
    },
    fm() { return next("demo-fm", [dawn[0], dusk[0], dawn[1], dusk[1], dawn[2], dusk[2]]); },
    stations({ offset }) { return page(stations, offset); },
    stationNext({ id }) {
      if (id === stations[0].id) return next(id, dawn);
      if (id === stations[1].id) return next(id, dusk);
      return [];
    },
    shows({ offset, query = "" }) {
      const rows = matches(show.title, query) ? [{ ...show, subscribed: signedIn && subscriptions.has(show.id) }] : [];
      return page(rows, offset);
    },
    show({ id, offset }) { return page(id === show.id ? episodes : [], offset); },
    comments({ trackId, offset }) {
      const rows = threads.get(trackId) ?? [];
      return page(rows.map(row => ({ ...row, liked: signedIn && row.liked })), offset);
    }
  };

  // 与 manifest.json 的 requiresAccount 一一对应。所有写入只认本实例已有的 ID。
  const memberActions = {
    signOut() { signedIn = false; },
    playlists({ offset }) {
      const favorites = savedLists().map(({ id, title, count }) => ({ id: String(id), title, count, owned: false }));
      return page([...owned.values()].map(summary).concat(favorites), offset);
    },
    playlist({ id, offset }) {
      const favorite = savedLists().find(list => String(list.id) === id);
      return page(owned.get(id)?.rows ?? contents.get(favorite) ?? [], offset);
    },
    createPlaylist({ title }) {
      const name = label(title, 240);
      if (name) return create(name);
    },
    renamePlaylist({ id, title }) {
      const list = owned.get(id);
      const name = label(title, 240);
      if (list && name) list.title = name;
    },
    deletePlaylist({ id }) { owned.delete(id); },
    addToPlaylist({ id, trackId }) {
      const rows = owned.get(id)?.rows;
      const track = tracks.get(trackId);
      if (rows && track && !rows.includes(track)) rows.push(track);
    },
    removeFromPlaylist({ id, trackId, index }) {
      const rows = owned.get(id)?.rows;
      if (Number.isInteger(index) && rows?.[index] && rows[index].id === trackId) rows.splice(index, 1);
    },
    movePlaylistTrack({ id, trackId, from, to }) {
      const rows = owned.get(id)?.rows;
      if (!Number.isInteger(from) || !Number.isInteger(to) || !rows?.[from] || !rows[to]) return;
      if (rows[from].id !== trackId) return;
      const [track] = rows.splice(from, 1);
      rows.splice(to, 0, track);
    },
    liked({ offset }) { return page([...liked].reverse(), offset); },
    recent({ offset }) { return page([...history].reverse(), offset); },
    played({ trackId }) {
      const track = tracks.get(trackId);
      if (track) {
        history.delete(track);
        history.add(track);
      }
    },
    like({ id, on }) { toggle(liked, tracks.get(id), on); },
    saveAlbum({ id, on }) { toggle(saved, byID("album", id), on); },
    followArtist({ id, on }) { toggle(followed, byID("artist", id), on); },
    savePlaylist({ id, on }) { toggle(saved, byID("playlist", id), on); },
    savedAlbums({ offset }) { return page([...saved].filter(row => row.kind === "album"), offset); },
    subscribeShow({ id, on }) { if (id === show.id) toggle(subscriptions, id, on); },
    likeEpisode({ id, on }) { toggle(liked, episodes.find(track => track.id === id), on); },
    postComment({ trackId, text }) {
      const rows = threads.get(trackId);
      const body = label(text, 2000);
      if (!rows || !body) return;
      const row = comment(profile.name, body);
      rows.unshift(row);
      return row;
    },
    likeComment({ trackId, id, on }) {
      const row = threads.get(trackId)?.find(item => item.id === id);
      if (row && typeof on === "boolean" && row.liked !== on) {
        row.liked = on;
        row.likes += on ? 1 : -1;
      }
    },
    devices() { return devices.map(device => ({ ...device, active: device.id === active })); },
    remoteState() { return remote(); },
    remoteUse({ deviceId }) { if (remotes.has(deviceId)) active = deviceId; },
    remotePlay({ trackId, position }) {
      const track = tracks.get(trackId);
      if (!track || !Number.isFinite(position)) return;
      const { title, duration } = track;
      Object.assign(remote(), { title, duration, position: clamp(position, duration), playing: true });
    },
    remotePause() { remote().playing = false; },
    remoteResume() { remote().playing = true; },
    remoteSeek({ position }) {
      if (Number.isFinite(position)) remote().position = clamp(position, remote().duration);
    },
    remoteVolume({ volume }) {
      if (Number.isFinite(volume)) remote().volume = clamp(volume, 100);
    }
  };

  // 此示例一次同步调用即可完成操作，无需中途交换 state 和 reply。
  return ({ operation, input }) => {
    let value;
    if (Object.hasOwn(publicActions, operation)) value = publicActions[operation](input);
    else if (signedIn && Object.hasOwn(memberActions, operation)) value = memberActions[operation](input);
    return { result: { value: value ?? null } };
  };
})()
