(() => {
  "use strict";

  const media = globalThis.DouyinLocalMedia;
  const folders = globalThis.DouyinFolders;
  const $ = id => document.getElementById(id);
  const tabs = document.querySelector(".tabs");
  let page;
  let mode = "current";
  let waitingForMedia = false;
  let busy = false;
  let selection = new Set();
  let currentSignature = "";
  let attention;
  let partial;
  let webSignature = "";
  const webSelections = new Map();
  let youtubeActive = false;
  let folderFeedback = "";

  const fingerprint = work => work?.id || work?.variants?.[0]?.urls?.[0] || "";
  const fileKey = file => file.kind + ":" + file.number;
  const chosenGallery = () => new Set([...$("gallery-list").querySelectorAll("input:checked")].map(input => input.value));
  const show = (id, on) => { $(id).hidden = !on; };

  function notify(message = "", error = false) {
    if (!message) folderFeedback = "";
    const element = $("feedback");
    element.textContent = message;
    element.dataset.error = String(error);
    element.hidden = !message;
  }

  function empty(title, message, siteButton = false) {
    show("work", false);
    show("empty", true);
    $("empty-title").textContent = title;
    $("empty-text").textContent = message;
    show("site-actions", siteButton);
  }

  function view(next) {
    mode = next;
    show("current", mode === "current");
    show("author", mode === "author");
    show("web-videos", mode === "web");
    show("youtube", mode === "youtube");
    $("current-tab").setAttribute("aria-pressed", String(mode === "current"));
    $("author-tab").setAttribute("aria-pressed", String(mode === "author"));
  }

  function checkRow(key, text, checked) {
    const row = document.createElement("label");
    row.className = "check-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = key;
    input.checked = checked;
    const label = document.createElement("span");
    label.textContent = text;
    label.title = text;
    row.append(input, label);
    return row;
  }

  function renderCurrent(work) {
    if (!work) {
      currentSignature = "";
      empty("等待作品加载", "请打开视频或图文，等播放画面出现后再试。");
      return;
    }
    show("empty", false);
    show("work", true);
    const same = fingerprint(work) === currentSignature;
    currentSignature = fingerprint(work);
    const image = $("preview-image");
    const preview = media.mediaUrl(work.cover[0] || work.album[0]?.still[0], page.platform);
    if (preview && image.getAttribute("src") !== preview) {
      image.hidden = true;
      image.src = preview;
    } else if (!preview) {
      image.hidden = true;
      image.removeAttribute("src");
    }
    $("work-type").textContent = work.album.length ? `图文 · ${work.album.length} 张` : work.variants.length ? "视频" : "作品";
    $("work-title").textContent = work.title;
    $("work-title").title = work.title;
    $("work-author").textContent = work.author;
    show("work-author", Boolean(work.author));
    const quality = $("quality");
    const qualityLabel = same ? quality.selectedOptions[0]?.textContent : "";
    quality.replaceChildren(...work.variants.map((variant, index) => new Option(variant.label, index)));
    if (qualityLabel) {
      const option = [...quality.options].find(item => item.textContent === qualityLabel);
      if (option) option.selected = true;
    }
    show("quality-wrap", work.variants.length > 0);
    quality.disabled = work.variants.length === 1;
    const files = media.primary(work);
    const checked = same ? chosenGallery() : null;
    $("gallery-list").replaceChildren(...work.album.length ? files.map(file =>
      checkRow(fileKey(file), `${file.kind === "motion" ? "实况" : "图片"} ${String(file.number).padStart(2, "0")}`,
        checked ? checked.has(fileKey(file)) : true)) : []);
    if (!same) $("gallery").open = false;
    show("gallery", work.album.length > 0);
    show("download", files.length > 0);
    show("download-cover", work.cover.length > 0);
    show("download-audio", work.audio.length > 0);
    show("extra-actions", work.cover.length > 0 || work.audio.length > 0);
    updateButtons();
  }

  function renderAuthor(works) {
    selection = new Set(works.filter(work => selection.has(work.id)).map(work => work.id));
    $("author-count").textContent = `${works.length} 项`;
    $("author-list").replaceChildren(...works.map(work =>
      checkRow(work.id, `${work.album.length ? "图文" : "视频"} · ${work.title}`, selection.has(work.id))));
    updateButtons();
  }

  function webItem(result, video, index) {
    const item = $("web-item").content.firstElementChild.cloneNode(true);
    const title = item.querySelector(".web-name");
    title.textContent = title.title = video.title;
    const hls = video.format === "hls";
    const format = video.format === "video" ? "视频" : video.format.toUpperCase();
    item.querySelector(".web-format").textContent = hls ? "HLS → MP4" : format;
    const size = video.size ? (video.size / 1024 / 1024).toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + " MB" : "";
    const qualities = video.hls?.qualities || [];
    const single = qualities.length === 1 ? qualities[0] : video;
    const fps = single.fps || video.hls?.fps;
    const quality = !qualities.length && video.hls?.kind === "master" ? "自动画质" :
      qualities.length <= 1 && (single.resolution || fps) ? media.qualityLabel(single.resolution, fps) : "";
    item.querySelector(".web-details").textContent = [quality, size, video.host].filter(Boolean).join(" · ");

    const button = item.querySelector("button");
    button.setAttribute("aria-label", "下载 " + video.title);
    const group = item.querySelector(".web-quality");
    if (qualities.length > 1) {
      const commonFps = qualities.every(q => q.fps === qualities[0].fps) && qualities[0].fps;
      if (commonFps) item.querySelector(".web-fps").textContent = commonFps + " 帧/秒";
      const auto = group.querySelector("input");
      auto.name = "web-quality-" + index;
      const selected = webSelections.get(video.url);
      for (const option of qualities) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "radio";
        input.name = auto.name;
        input.value = option.key;
        const text = document.createElement("span");
        text.textContent = option.resolution + "p";
        if (!commonFps && option.fps) {
          const rate = document.createElement("small");
          rate.textContent = option.fps + " 帧";
          text.append(rate);
        }
        label.append(input, text);
        group.querySelector(".web-options").append(label);
        if (selected === option.key) input.checked = true;
      }
      group.addEventListener("change", event => webSelections.set(video.url, event.target.value));
    } else {
      group.remove();
      if (result.videos.length > 1) {
        item.className = "compact";
        button.className = "outline";
        button.textContent = "下载";
      }
    }
    button.addEventListener("click", () => submitWebVideo(result, video.url, item.querySelector("input:checked")?.value));
    return item;
  }

  function renderWebVideos(result) {
    const videos = result.videos || [];
    if (!videos.length) {
      webSignature = "";
      view("current");
      if (result.reload) empty("暂时无法读取网页", "刷新视频页面后再试。");
      else empty("尚未识别到视频", "先在网页上播放视频，检测到的下载项会出现在这里。");
      return;
    }
    view("web");
    const signature = JSON.stringify([result.tabId, result.pageUrl, videos]);
    if (signature === webSignature) return;
    webSignature = signature;
    $("web-count").textContent = videos.length + " 个";
    $("web-list").replaceChildren(...videos.map((video, index) => webItem(result, video, index)));
  }

  function updateButtons() {
    const work = page?.current;
    const count = chosenGallery().size;
    $("gallery-count").textContent = `已选 ${count}`;
    $("download-label").textContent = work?.album.length ? `下载图集（${count} 项）` : "下载视频";
    $("download").disabled = busy || (Boolean(work?.album.length) && count === 0);
    $("download-cover").disabled = $("download-audio").disabled = busy;
    $("download-author").disabled = busy || !selection.size;
    $("download-youtube").disabled = busy || youtubeActive;
    const config = media.platforms[page?.platform];
    const partCount = config?.supportsParts && page.parts?.count;
    $("download-audio").textContent = config?.audioLabel || "保存音频";
    show("parts-actions", Boolean(partCount));
    $("download-parts").disabled = busy || !partCount;
    $("download-parts").textContent = partCount ? `下载分P（${partCount} P）` : "下载分P";
    $("download-loaded").disabled = busy || !partial?.works.length;
    $("download-loaded").hidden = !partial?.works.length;
    $("select-all").disabled = !page?.author?.length;
    $("select-all").textContent = selection.size && selection.size === page?.author?.length ? "取消全选" : "全选";
    $("author-label").textContent = selection.size ? `下载 ${selection.size} 个作品` : "下载所选作品";
    for (const control of $("web-list").querySelectorAll("button, input")) control.disabled = busy;
  }

  async function readSpecialized(tabId, platform, message) {
    const config = media.platforms[platform];
    const readParts = message.type === "read-parts";
    if (readParts && (!config.supportsParts || !media.isWorkId(message.id, platform))) return null;
    const request = {
      type: "read-media", origin: config.site, readEvent: media.readEvent, mediaEvent: media.mediaEvent,
      timeout: readParts ? 23000 : config.pageTimeout,
      args: readParts ? ["parts", message.id, media.batchQuality(message.preferred)] : [],
    };
    const send = () => chrome.tabs.sendMessage(tabId, request, { frameId: 0 });
    const result = await send().catch(() => null);
    if (result || message.type !== "read-page") return result;
    const target = { tabId };
    const tab = await chrome.tabs.get(tabId);
    if (media.platformForUrl(tab.url) !== platform) return null;
    await chrome.scripting.executeScript({ target, files: ["media.js", config.pageScript], world: "MAIN" });
    await chrome.scripting.executeScript({ target, files: ["content.js"] });
    return send();
  }

  async function read(message = { type: "read-page" }, rescan = true) {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const platform = media.platformForUrl(tab?.url);
    if (!tab?.id || !platform) return { outside: true };
    try {
      if (platform === "web") {
        const result = await chrome.runtime.sendMessage({ type: "read-web", tabId: tab.id, rescan });
        return result ? { ...result, tabId: tab.id, platform } : { reload: true, platform };
      }
      if (platform === "youtube") {
        const videoId = media.youTubeId(tab.url);
        const title = tab.title?.replace(/\s*[-–]\s*YouTube\s*$/i, "").trim() || "YouTube 视频";
        return { platform, tabId: tab.id, videoId, title };
      }
      const result = await readSpecialized(tab.id, platform, message);
      return result ? { ...result, platform } : { reload: true, platform };
    } catch {
      return { reload: true, platform };
    }
  }

  async function openSettings(platform = page?.platform) {
    if (!platform) {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      platform = media.platformForUrl(tab?.url);
    }
    if (!platform || platform === media.defaultPlatform) return chrome.runtime.openOptionsPage();
    return chrome.tabs.create({ url: chrome.runtime.getURL("settings.html?" + new URLSearchParams({ platform })) });
  }

  function display(result, initial = false) {
    const changedPlatform = !page || page.platform !== result.platform;
    if (page?.platform !== result.platform || page?.parts?.id !== result.parts?.id) partial = null;
    page = result;
    if (changedPlatform) void updateQueue();
    const config = media.platforms[result.platform];
    const name = config?.name;
    $("brand-title").textContent = name ? name + "下载" : "视频下载";
    waitingForMedia = false;
    tabs.hidden = !page.profile;
    if (result.platform === "web") {
      renderWebVideos(result);
      updateButtons();
      return;
    }
    if (result.platform === "youtube") {
      view(result.videoId ? "youtube" : "current");
      if (result.videoId) $("youtube-title").textContent = result.title;
      else empty("请打开 YouTube 视频", "进入具体的视频或 Shorts 播放页后再下载。");
      updateButtons();
      return;
    }
    if (result.outside || result.reload) {
      view("current");
      if (result.outside) empty("先打开支持的视频网站", "打开视频后，再点工具栏里的扩展图标。", true);
      else empty("请刷新" + name + "页面", "刷新后，扩展就能读取当前页面。");
      updateButtons();
      return;
    }
    if (initial || !page.profile || mode === "author" && page.current && !page.author.length) {
      view(page.profile && !page.current ? "author" : "current");
    }
    waitingForMedia = (!page.current || config?.waitForVideo && !page.current.variants.length) &&
      (!page.profile || !page.author.length);
    renderCurrent(page.current);
    renderAuthor(page.author);
  }

  async function refresh(initial = false, rescan = true) {
    $("refresh").disabled = true;
    try {
      display(await read(undefined, rescan), initial);
    } catch {
      empty("暂时无法读取页面", "请刷新视频页面后重试。");
    } finally {
      $("refresh").disabled = false;
    }
  }

  function bindFiles(work, files, quality = "", partGroup) {
    return files.map(file => ({ ...file, id: work.id, title: work.title, author: work.author, quality, partGroup }));
  }

  // Use the download click before a slow page scan consumes Chrome's user activation.
  async function restoreAccess(platform, pendingId) {
    const folderId = pendingId || (await folders.settings(platform)).folderId;
    const handle = folderId && await folders.folder(folderId);
    if (!handle) {
      await openSettings(platform);
      return false;
    }
    let access = await handle.queryPermission(folders.permission).catch(() => null);
    if (access === "granted" && !pendingId) return true;
    if (access === "prompt") {
      notify("已记住「" + handle.name + "」。若有「每次访问都允许」，可选择它保留权限。");
      access = await handle.requestPermission(folders.permission).catch(() => null);
      if (access && access !== "granted") {
        notify("未获得写入权限，已保留原文件夹。可在下载设置中重新授权。", true);
        return false;
      }
    }
    if (access === "granted" && await chrome.runtime.sendMessage({ type: "folder-authorized", folderId })) {
      notify();
      return true;
    }
    if (pendingId) {
      await chrome.tabs.create({ url: chrome.runtime.getURL("settings.html?" + new URLSearchParams({ folder: folderId, platform })) });
    } else await openSettings(platform);
    return false;
  }

  async function submit(message, platform, skippedQuality = 0) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result) throw new Error("无法提交下载，请重试。");
    if (result.changed) throw new Error("视频来源已变化，请重新选择。");
    if (result.needsFolder) {
      notify("请在下载设置中选择文件夹或恢复访问权限。", true);
      await openSettings(platform);
      return;
    }
    if (result.added) {
      const submitted = result.added === result.requested ? `已提交 ${result.added} 个文件` :
        `已提交 ${result.added} / ${result.requested} 个文件，其余可能已在队列中或超过队列容量。`;
      notify(submitted + (skippedQuality ? `。已跳过 ${skippedQuality} 个无合适画质的作品。` : ""));
    } else notify("文件已在队列中，或当前没有可用地址。", true);
    await updateQueue();
  }

  async function submitWebVideo({ tabId, pageUrl }, url, quality) {
    if (busy) return;
    busy = true;
    updateButtons();
    notify();
    try {
      if (!await restoreAccess("web")) return;
      await submit({ type: "enqueue-web", tabId, pageUrl, url, quality }, "web");
    } catch (error) {
      notify(error.message || "下载请求失败，请重新播放视频。", true);
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function submitYouTubeVideo() {
    if (busy || youtubeActive || !page?.videoId) return;
    busy = true;
    updateButtons();
    notify();
    try {
      await submit({ type: "enqueue-youtube", tabId: page.tabId, videoId: page.videoId }, "youtube");
    } catch (error) {
      notify(error.message || "无法开始 YouTube 下载。", true);
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function enqueue(which) {
    if (busy) return;
    busy = true;
    updateButtons();
    notify();
    try {
      const original = page;
      const label = $("quality").selectedOptions[0]?.textContent;
      const gallery = chosenGallery();
      const ids = new Set(selection);
      if (!await restoreAccess(original.platform)) return;
      const latest = await read();
      if (latest.platform !== original.platform) {
        display(latest);
        throw new Error("页面已切换，请重新选择作品。");
      }
      let files = [];
      let skippedQuality = 0;
      if (which === "parts" || which === "loaded") {
        if (!latest.parts || latest.parts.id !== original.parts?.id) {
          display(latest);
          throw new Error("页面中的分P已变化，请重新选择。");
        }
        notify("正在读取分P，请稍候…");
        const settings = await chrome.runtime.sendMessage({ type: "status", platform: latest.platform });
        if (!settings) throw new Error("无法读取优先画质设置，请重试。");
        const response = await read({ type: "read-parts", id: latest.parts.id, preferred: settings.batchQuality });
        const result = response.partsResult;
        if (!result || response.platform !== latest.platform) throw new Error("暂时无法读取分P，请刷新作品后重试。");
        skippedQuality = result.skippedQuality || 0;
        if (!result.complete && which === "parts") {
          partial = result;
          const amount = `${result.available}${result.count > result.available ? " / " + result.count : ""}`;
          if (skippedQuality && !result.works.length) throw new Error("已读取的作品没有符合偏好的画质。");
          notify(result.works.length ? `已找到 ${amount} P。可重试或先下载已读取的分P。` :
            "暂时未读取到分P，请等播放器加载后重试。", true);
          return;
        }
        partial = null;
        const partGroup = { id: result.id, title: result.title };
        files = result.works.flatMap(work => bindFiles(work, media.primary(work), work.variants[0]?.label, partGroup));
      } else if (which === "author") {
        if (!latest.profile || latest.profile !== original.profile) throw new Error("页面已切换，请重新选择作品。");
        const works = latest.author?.filter(work => ids.has(work.id)) || [];
        if (works.length !== ids.size) throw new Error("可下载的作品已变化，请重新选择。");
        files = works.flatMap(work => bindFiles(work, media.primary(work)));
      } else {
        const work = latest.current;
        if (!work || !fingerprint(work) || fingerprint(work) !== fingerprint(original.current)) {
          display(latest);
          throw new Error("作品已切换，请确认后再下载。");
        }
        if (which === "primary") {
          const quality = work.variants.findIndex(item => item.label === label);
          if (label && quality < 0) {
            display(latest);
            throw new Error("可用画质已变化，请再次选择。");
          }
          const selected = media.primary(work, quality).filter(file => !work.album.length || gallery.has(fileKey(file)));
          files = bindFiles(work, selected, label);
        } else {
          files = bindFiles(work, [{ kind: which, number: 0, urls: work[which] }]);
        }
      }
      if (!files.length) throw new Error(skippedQuality ? "这批作品没有符合偏好的画质。" : "请选择要保存的文件。");
      await submit({ type: "enqueue", platform: latest.platform, files }, latest.platform, skippedQuality);
    } catch (error) {
      notify(error.message || "下载请求失败，请重新打开作品。", true);
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function updateQueue() {
    if (!page) return;
    try {
      const platform = page?.platform;
      const queue = await chrome.runtime.sendMessage({ type: "status", platform });
      if (!queue || platform !== page?.platform) return;
      youtubeActive = platform === "youtube" && Boolean(queue.active);
      $("download-youtube").textContent = youtubeActive ? "正在下载…" : "下载视频";
      $("download-youtube").disabled = busy || youtubeActive;
      const parts = [
        queue.active ? `下载中 ${queue.active}` : "",
        queue.percent === null ? "" : `${queue.percent}%`,
        queue.waiting ? `排队 ${queue.waiting}` : "",
        queue.completed ? `完成 ${queue.completed}` : "",
        queue.failed ? `失败 ${queue.failed}` : "",
        queue.blocked > 1 ? `待处理 ${queue.blocked}` : "",
      ].filter(Boolean);
      const location = queue.folderPath || queue.folderName;
      $("download-location").textContent = page?.outside ? "在设置中选择各平台的下载位置" :
        location ? "保存至 " + location : "尚未设置下载文件夹";
      $("queue-status").textContent = parts.join(" · ");
      show("queue-status", parts.length > 0);
      show("open-folder", queue.completed > 0 && queue.canOpenFolder);
      const mediaErrors = {
        NETWORK_FAILED: "下载连接中断，请刷新视频页后重试。",
        NETWORK_PLAYLIST: "无法读取视频清单，请刷新视频页后重试。",
        NETWORK_SEGMENT: "音视频分段下载失败，请检查网络后重试。",
        SERVER_BAD_CONTENT: "服务器未返回有效的媒体内容，请重新播放后重试。",
        SERVER_ACCESS_DENIED: "服务器拒绝访问，请刷新视频页后重试。",
        FILE_NotFoundError: "下载文件夹已移动或删除，请重新选择。",
        FILE_QuotaExceededError: "磁盘空间不足，请清理空间后重试。",
        SOURCE_EXPIRED: "媒体地址已过期，请重新打开作品后下载。",
        SOURCE_ENCRYPTED: "该 HLS 流已加密。",
        SOURCE_LIVE: "该 HLS 流正在直播，仅支持保存点播视频。",
        SOURCE_UNSUPPORTED: "该媒体流没有可保存的视频轨道，或格式无法转换。",
        HOST_NOT_READY: "YouTube 下载组件未连接。请运行扩展目录中的 native/install-youtube-host.ps1。",
        TOOLS_MISSING: "YouTube 下载需要 yt-dlp 和 FFmpeg。",
        INVALID_FOLDER: "YouTube 保存路径不可用，请在设置中检查路径。",
        INVALID_VIDEO: "当前 YouTube 视频地址无效。",
        SIGN_IN_REQUIRED: "YouTube 要求登录后访问此视频。",
        VIDEO_UNAVAILABLE: "YouTube 当前无法提供此视频。",
        HOST_FAILED: "YouTube 下载组件运行失败。",
        DOWNLOAD_FAILED: "YouTube 未提供可下载的媒体，或下载中断。",
      };
      if (platform === "youtube" && queue.lastError) notify(mediaErrors[queue.lastError] || "YouTube 下载失败。", true);
      else if (platform === "youtube" && queue.saved) notify("已保存 " + queue.saved);
      $("queue-status").title = mediaErrors[queue.lastError] ||
        (queue.lastError?.startsWith("FILE_") ? "文件写入失败，请检查目录权限和可用空间。" :
          queue.lastError ? "媒体地址暂时不可用，请打开作品重试。" : "");
      const failure = platform !== "youtube" && queue.failed && $("queue-status").title;
      const errorText = folderFeedback || (failure ? "上次下载失败 · " + failure : "");
      if ($("queue-error").textContent !== errorText) $("queue-error").textContent = errorText;
      show("queue-error", Boolean(errorText));
      attention = queue.attention;
      show("attention", Boolean(attention));
      if (attention) {
        $("attention-title").textContent = attention.conflict ? "发现同名文件" : "下载文件夹需要授权";
        $("attention-file").textContent = attention.conflict?.path || "授权后会继续此前提交的下载。";
        show("conflict-actions", Boolean(attention.conflict));
        show("authorize-folder", !attention.conflict);
        document.querySelector('[data-resolution="overwrite"]').disabled = !attention.conflict?.canOverwrite;
      }
    } catch {
      $("queue-status").textContent = "通过下载记录查看进度";
      show("open-folder", false);
      show("queue-status", true);
    }
  }

  $("preview-image").addEventListener("load", () => show("preview-image", true));
  $("preview-image").addEventListener("error", () => show("preview-image", false));
  $("gallery-list").addEventListener("change", updateButtons);
  $("author-list").addEventListener("change", event => {
    const { value, checked } = event.target;
    if (checked) selection.add(value);
    else selection.delete(value);
    updateButtons();
  });
  $("select-all").addEventListener("click", () => {
    selection = new Set(selection.size === page.author.length ? [] : page.author.map(work => work.id));
    renderAuthor(page.author);
  });
  $("refresh").addEventListener("click", () => { notify(); refresh(); });
  $("settings").addEventListener("click", () => openSettings());
  $("current-tab").addEventListener("click", () => { notify(); view("current"); });
  $("author-tab").addEventListener("click", () => { notify(); view("author"); });
  $("download").addEventListener("click", () => enqueue("primary"));
  $("download-cover").addEventListener("click", () => enqueue("cover"));
  $("download-audio").addEventListener("click", () => enqueue("audio"));
  $("download-author").addEventListener("click", () => enqueue("author"));
  $("download-parts").addEventListener("click", () => enqueue("parts"));
  $("download-youtube").addEventListener("click", submitYouTubeVideo);
  $("download-loaded").addEventListener("click", () => enqueue("loaded"));
  $("conflict-actions").addEventListener("click", async event => {
    const action = event.target.dataset.resolution;
    if (action && attention) {
      try {
        await chrome.runtime.sendMessage({ type: "resolve-conflict", id: attention.id, action });
      } catch {
        notify("无法处理同名文件，请重试。", true);
      }
      await updateQueue();
    }
  });
  $("authorize-folder").addEventListener("click", async () => {
    if (!attention?.folderId) return;
    $("authorize-folder").disabled = true;
    try {
      if (await restoreAccess(attention.platform, attention.folderId)) await updateQueue();
    } catch {
      notify("无法恢复文件夹访问权限，请打开下载设置检查。", true);
    } finally {
      $("authorize-folder").disabled = false;
    }
  });
  for (const { name, site } of Object.values(media.platforms)) {
    if (!site) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "outline";
    button.textContent = "打开" + name;
    button.addEventListener("click", () => chrome.tabs.create({ url: site }));
    $("site-actions").append(button);
  }
  $("open-folder").addEventListener("click", async () => {
    $("open-folder").disabled = true;
    folderFeedback = "";
    try {
      const result = await chrome.runtime.sendMessage({ type: "open-completed-folder", platform: page?.platform });
      if (!result?.opened && !result?.canceled) {
        folderFeedback = ["HOST_NOT_READY", "INVALID_REQUEST"].includes(result?.error)
          ? "请运行 native/install-youtube-host.ps1 安装或更新本机组件。"
          : "无法打开下载文件夹，请检查目录是否已移动及设置中的完整路径。";
      }
    } catch {
      folderFeedback = "无法打开下载文件夹，请重新打开扩展后重试。";
    } finally {
      $("open-folder").disabled = false;
      await updateQueue();
    }
  });
  $("open-downloads").addEventListener("click", () => chrome.tabs.create({ url: "chrome://downloads/" }));

  refresh(true);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && page?.platform === "web" && changes[media.webStorageKey(page.tabId)] && !$("refresh").disabled) {
      void refresh(false, false);
    }
  });
  setInterval(() => {
    if (waitingForMedia && !busy && !$("refresh").disabled) refresh();
  }, 1600);
  setInterval(updateQueue, 1200);
})();
