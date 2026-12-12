globalThis.DouyinFolders = (() => {
  let database;
  const permission = { mode: "readwrite" };
  const media = globalThis.DouyinLocalMedia;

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

  async function read(key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const request = db.transaction("settings").objectStore("settings").get(key);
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

  async function settings(platform) {
    const saved = await read(currentKey(platform));
    return { folderId: "", name: "", path: "", ...saved, naming: media.normalizeNaming(saved?.naming),
      batchQuality: media.batchQuality(saved?.batchQuality),
    };
  }

  function folder(id) { return read("folder:" + id); }

  function select(handle, platform) {
    return navigator.locks.request("douyin-folder-settings", async () => {
      const current = await settings(platform);
      const previous = await folder(current.folderId);
      const same = previous && await handle.isSameEntry(previous);
      let folderId = current.folderId;
      if (!same) {
        folderId = "";
        for (const otherPlatform of Object.keys(media.platforms)) {
          if (otherPlatform === platform) continue;
          const other = await settings(otherPlatform);
          const otherFolder = other.folderId && await folder(other.folderId);
          if (otherFolder && await handle.isSameEntry(otherFolder)) {
            folderId = other.folderId;
            break;
          }
        }
        folderId ||= crypto.randomUUID();
      }
      await write([
        ["folder:" + folderId, handle],
        [currentKey(platform), { ...current, folderId, name: handle.name, path: same ? current.path : "" }],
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

  function setPath(id, input, platform) {
    return navigator.locks.request("douyin-folder-settings", async () => {
      const current = await settings(platform);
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
      await write([[currentKey(platform), { ...current, path }]]);
      return path;
    });
  }

  return { settings, folder, select, rename, setBatchQuality, setPath, permission };
})();
