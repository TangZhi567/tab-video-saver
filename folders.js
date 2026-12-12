globalThis.DouyinFolders = (() => {
  let database;
  const permission = { mode: "readwrite" };
  const media = globalThis.DouyinLocalMedia;
  const historyKey = "recent-folders";

  function open() {
    return database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("douyin-destinations", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("settings");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(error => {
      database = null;
      throw error;
    });
  }

  function read(store, key) {
    return new Promise((resolve, reject) => {
      const request = store.get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function write(entries) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("settings", "readwrite");
      const store = transaction.objectStore("settings");
      for (const [key, value] of entries) store.put(value, key);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  }

  const currentKey = (platform = media.defaultPlatform) => platform === media.defaultPlatform ? "current" : "current:" + platform;

  function locations(profiles) {
    const byId = new Map();
    for (const [platform, { folderId, name, path }] of Object.entries(profiles)) {
      if (!folderId) continue;
      if (!byId.has(folderId)) byId.set(folderId, { name, path, platforms: [] });
      const entry = byId.get(folderId);
      entry.path ||= path;
      entry.platforms.push(platform);
    }
    return byId;
  }

  async function profiles() {
    const store = (await open()).transaction("settings").objectStore("settings");
    const entries = await Promise.all(Object.keys(media.platforms).map(async platform => {
      const saved = await read(store, currentKey(platform));
      return [platform, { folderId: "", name: "", path: "", ...saved,
        naming: media.normalizeNaming(saved?.naming), batchQuality: media.batchQuality(saved?.batchQuality) }];
    }));
    // Older versions stored the folder and its display path separately on each platform.
    const all = Object.fromEntries(entries);
    const known = locations(all);
    for (const profile of Object.values(all)) {
      if (!profile.folderId && known.size === 1) {
        const [folderId, { name, path }] = known.entries().next().value;
        Object.assign(profile, { folderId, name, path });
      } else if (profile.folderId) {
        profile.path ||= known.get(profile.folderId).path;
      }
    }
    return all;
  }

  async function settings(platform = media.defaultPlatform) { return (await profiles())[platform]; }

  async function folder(id) {
    return read((await open()).transaction("settings").objectStore("settings"), "folder:" + id);
  }

  async function savedLocations(all) {
    const known = locations(all);
    const recent = await read((await open()).transaction("settings").objectStore("settings"), historyKey);
    for (const [id, { name, path }] of recent || []) {
      if (!known.has(id)) known.set(id, { name, path, platforms: [] });
    }
    return known;
  }

  function select(handle, platform = media.defaultPlatform) {
    return navigator.locks.request("douyin-folder-settings", async () => {
      const all = await profiles();
      const known = await savedLocations(all);
      let folderId, path = "";
      for (const [id, location] of known) {
        const existing = await folder(id);
        if (existing && await handle.isSameEntry(existing).catch(() => false)) {
          folderId = id;
          path = location.path;
          break;
        }
      }
      folderId ||= crypto.randomUUID();
      // Save inherited locations too, so changing one platform leaves the others in place.
      Object.assign(all[platform], { folderId, name: handle.name, path });
      const active = locations(all);
      const recent = [...known].filter(([id]) => !active.has(id)).slice(0, 8)
        .map(([id, { name, path }]) => [id, { name, path }]);
      await write([
        ["folder:" + folderId, handle],
        [historyKey, recent],
        ...Object.entries(all).map(([id, profile]) => [currentKey(id), profile]),
      ]);
      return folderId;
    });
  }

  function rename(naming, platform) {
    return navigator.locks.request("douyin-folder-settings", async () => {
      await write([[currentKey(platform), { ...await settings(platform), naming: media.normalizeNaming(naming) }]]);
    });
  }

  function setBatchQuality(preferred, platform) {
    return navigator.locks.request("douyin-folder-settings", async () => {
      const batchQuality = media.batchQuality(preferred);
      await write([[currentKey(platform), { ...await settings(platform), batchQuality }]]);
    });
  }

  function setPath(id, input, platform = media.defaultPlatform) {
    return navigator.locks.request("douyin-folder-settings", async () => {
      const all = await profiles();
      const current = all[platform];
      if (!id || id !== current.folderId) throw new Error("下载文件夹已更换，请刷新设置页后再保存。");
      const path = input.trim().replace(/^"([^"]*)"$/, "$1");
      if (path) {
        const windows = /^[a-z]:[\\/]|^\\\\[^\\/]+[\\/][^\\/]+/i.test(path);
        const parts = path.split(windows ? /[\\/]+/ : "/").filter(Boolean);
        if ((!windows && !path.startsWith("/")) || parts.some(part => part === "." || part === "..")) {
          throw new Error("请粘贴从盘符或根目录开始的完整路径。");
        }
        const name = parts.at(-1)?.normalize("NFC");
        const selected = current.name.normalize("NFC");
        if (windows ? name?.toLowerCase() !== selected.toLowerCase() : name !== selected) {
          throw new Error("路径末尾应与已授权的文件夹名称一致。");
        }
      }
      await write(Object.entries(all).filter(([, profile]) => profile.folderId === id)
        .map(([key, profile]) => [currentKey(key), { ...profile, path }]));
      return path;
    });
  }

  return { settings, profiles, savedLocations, folder, select, rename, setBatchQuality, setPath, permission };
})();
