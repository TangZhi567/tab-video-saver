(() => {
  const folders = globalThis.DouyinFolders;
  const media = globalThis.DouyinLocalMedia;
  const $ = id => document.getElementById(id);
  const params = new URL(location.href).searchParams;
  const requestedId = params.get("folder");
  const platform = media.platformId(params.get("platform"));
  const config = media.platforms[platform];
  for (const [id, { name }] of Object.entries(media.platforms)) {
    const link = document.createElement("a");
    link.href = "settings.html?" + new URLSearchParams({ platform: id });
    link.textContent = name;
    if (id === platform) link.setAttribute("aria-current", "page");
    $("platform-tabs").append(link);
  }
  $("platform-tabs").hidden = Boolean(requestedId);
  $("back").href = "settings.html?" + new URLSearchParams({ platform });
  const pathInput = $("folder-path");
  const reuse = $("reuse-folder");
  const names = $("naming-fields");
  const batchQuality = $("batch-quality");
  batchQuality.replaceChildren(...media.batchQualities.map(value => new Option(
    value === "best" ? "最高可用画质" : media.qualityLabel(...value.split(":").map(Number)), value,
  )));
  const fieldLabels = platform === "web" ? { author: "网站", title: "标题" } : media.namingFields;
  const normalizeNaming = value => {
    const fields = media.normalizeNaming(value).filter(field => Object.hasOwn(fieldLabels, field));
    return fields.length ? fields : media.normalizeNaming();
  };
  let handle;
  let folderId;
  let savedPath = "";
  let naming = normalizeNaming();

  function feedback(message = "", error = false) {
    $("settings-feedback").textContent = message;
    $("settings-feedback").dataset.error = String(error);
  }

  function renderNaming(focusField, focusMove) {
    const fields = [...naming, ...Object.keys(fieldLabels).filter(field => !naming.includes(field))];
    let focus;
    names.replaceChildren(...fields.map((field, index) => {
      const checked = index < naming.length;
      const label = fieldLabels[field];
      const row = document.createElement("li");
      row.dataset.selected = String(checked);
      const choice = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = checked;
      input.disabled = checked && naming.length === 1;
      input.dataset.field = field;
      choice.append(input, label);
      row.append(choice);

      const moves = document.createElement("div");
      moves.className = "naming-order";
      moves.hidden = !checked;
      for (const [move, symbol, title] of [[-1, "↑", "上移"], [1, "↓", "下移"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "outline order-button";
        button.dataset.move = move;
        button.dataset.field = field;
        button.textContent = symbol;
        button.title = label + title;
        button.setAttribute("aria-label", button.title);
        button.disabled = index + move < 0 || index + move >= naming.length;
        moves.append(button);
        if (field === focusField && move === focusMove && !button.disabled) focus = button;
      }
      row.append(moves);
      if (field === focusField && !focus) focus = input;
      return row;
    }));
    $("example").textContent = media.filename({
      title: "周末去看海", author: platform === "web" ? "example.com" : "小林", id: config.exampleWorkId, platform,
    }, "video", 0, naming) + ".mp4";
    focus?.focus();
  }

  async function saveNaming(fields, focusField, focusMove) {
    naming = fields;
    renderNaming(focusField, focusMove);
    feedback();
    try {
      await folders.rename(fields, platform);
    } catch {
      if (naming !== fields) return;
      naming = normalizeNaming((await folders.settings(platform).catch(() => ({}))).naming);
      renderNaming(focusField);
      feedback("命名设置保存失败，请重试。", true);
    }
  }

  function updatePathActions() {
    $("save-path").hidden = pathInput.readOnly || pathInput.value === savedPath;
  }

  async function refresh() {
    const profiles = await folders.profiles();
    const settings = profiles[platform];
    folderId = requestedId || settings.folderId;
    handle = folderId && await folders.folder(folderId);
    const granted = handle && await handle.queryPermission(folders.permission) === "granted";
    const locations = await folders.savedLocations(profiles);
    const shared = locations.get(folderId)?.platforms.length > 1;
    locations.delete(folderId);
    reuse.hidden = Boolean(requestedId) || !locations.size;
    reuse.replaceChildren(new Option("使用已记录的文件夹…", ""), ...Array.from(locations, ([id, entry]) => {
      const names = entry.platforms.map(key => media.platforms[key].name).join("、") || "最近使用";
      return new Option((entry.path || entry.name) + "（" + names + "）", id);
    }));
    savedPath = folderId === settings.folderId ? settings.path : "";
    pathInput.value = savedPath;
    pathInput.placeholder = handle?.name || (platform === "youtube" ? "Windows 下载文件夹" : "尚未选择文件夹");
    pathInput.readOnly = !handle || Boolean(requestedId);
    $("folder-status").hidden = !handle;
    $("folder-status").textContent = granted ? "已授权" : "已记录 · 待授权";
    $("folder-status").dataset.granted = String(Boolean(granted));
    const hint = shared ? "共用此文件夹的平台会同步完整路径。更换文件夹只影响当前平台。" :
      handle ? "可粘贴资源管理器中的完整路径。" :
        locations.size ? "可使用已记录的文件夹，也可以选择新文件夹。" : "选择一次，其他未设置的平台将共用此文件夹。";
    $("folder-hint").textContent = handle && !granted ? "无需重选目录。点击「重新授权」，若 Chrome 提供「每次访问都允许」，请选择该项以保留权限。" :
      requestedId ? "此文件夹用于之前提交的下载。" :
      platform === "youtube" && !savedPath ? "YouTube 默认保存到 Windows 下载文件夹。要使用所选目录，请粘贴并保存完整路径。" : hint;
    $("pick").hidden = Boolean(requestedId);
    $("pick").disabled = false;
    $("pick").textContent = handle ? "更换文件夹" : "选择文件夹";
    $("grant").hidden = !handle || Boolean(granted);
    $("back").hidden = !requestedId;
    $("naming-settings").hidden = Boolean(requestedId);
    $("batch-settings").hidden = Boolean(requestedId) || !config.supportsParts;
    batchQuality.value = settings.batchQuality;
    batchQuality.disabled = false;
    updatePathActions();
    naming = normalizeNaming(settings.naming);
    renderNaming();
  }

  async function authorized(id) {
    const ok = await chrome.runtime.sendMessage({ type: "folder-authorized", folderId: id });
    await refresh();
    feedback(ok ? "已保存，可以返回视频页面继续下载。" : "文件夹已选择，请确认 Chrome 的访问权限。", !ok);
  }

  reuse.addEventListener("change", async () => {
    if (!reuse.value) return;
    reuse.disabled = true;
    feedback();
    try {
      const chosen = await folders.folder(reuse.value);
      await authorized(await folders.select(chosen, platform));
    } catch {
      reuse.value = "";
      feedback("无法使用该文件夹，请重新选择。", true);
    } finally {
      reuse.disabled = false;
    }
  });

  $("pick").addEventListener("click", async () => {
    feedback();
    try {
      const chosen = await window.showDirectoryPicker({ id: platform + "-downloads", mode: "readwrite", startIn: "downloads" });
      await authorized(await folders.select(chosen, platform));
    } catch (error) {
      if (error.name !== "AbortError") feedback("无法使用该文件夹，请选择一个可写入的普通文件夹。", true);
    }
  });

  $("grant").addEventListener("click", async () => {
    try {
      if (await handle.requestPermission(folders.permission) === "granted") await authorized(folderId);
      else feedback("请允许 Chrome 访问此文件夹。", true);
    } catch {
      feedback("授权失败，请重新选择文件夹。", true);
    }
  });

  $("path-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (pathInput.readOnly || pathInput.value === savedPath) return;
    const draft = pathInput.value;
    try {
      savedPath = await folders.setPath(folderId, draft, platform);
      if (pathInput.value === draft) await refresh();
      updatePathActions();
      feedback("路径已保存，共用此文件夹的平台已同步。");
    } catch (error) {
      feedback(error.message || "保存路径失败，请重试。", true);
    }
  });

  pathInput.addEventListener("input", () => {
    feedback();
    updatePathActions();
  });
  pathInput.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    $("path-form").requestSubmit();
  });

  names.addEventListener("change", event => {
    const { field } = event.target.dataset;
    if (!field) return;
    const fields = event.target.checked ? [...naming, field] : naming.filter(value => value !== field);
    if (fields.length) void saveNaming(fields, field);
  });

  names.addEventListener("click", event => {
    const { field, move } = event.target.dataset;
    if (!move) return;
    const index = naming.indexOf(field);
    const next = index + Number(move);
    if (index < 0 || next < 0 || next >= naming.length) return;
    const fields = [...naming];
    [fields[index], fields[next]] = [fields[next], fields[index]];
    void saveNaming(fields, field, Number(move));
  });

  batchQuality.addEventListener("change", async () => {
    try {
      await folders.setBatchQuality(batchQuality.value, platform);
      feedback("优先画质已保存。");
    } catch {
      feedback("优先画质保存失败，请重试。", true);
    }
  });

  function reloadSettings() {
    refresh().catch(() => feedback("无法读取下载设置，请刷新页面。", true));
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && pathInput.value === savedPath) reloadSettings();
  });
  reloadSettings();
})();
