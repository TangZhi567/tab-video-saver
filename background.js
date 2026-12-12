import "./media.js";
import "./folders.js";
import "./disk.js";
import { readWebVideos, refreshWebBadges } from "./web-video.js";
import { downloadYouTube, youTubeStatus, hostName } from "./youtube.js";

const media = globalThis.DouyinLocalMedia;
const folders = globalThis.DouyinFolders;
const disk = globalThis.DouyinDisk;
const storageKey = "downloadQueue";
const alarm = "resume-download-queue";
const limit = 4;
const capacity = 500;
const kinds = new Set(["video", "image", "motion", "cover", "audio"]);
const retryable = /^(?:NETWORK_|SERVER_)/;
const invalidDownloads = new Set();
let statePromise;
let serial = Promise.resolve();
const transfers = new Map();
let keepAlive;

function run(operation) {
  const pending = serial.then(operation);
  serial = pending.catch(error => console.warn("视频下载队列", error.message));
  return pending;
}

function state() {
  return statePromise ??= chrome.storage.local.get(storageKey)
    .then(saved => ({ waiting: [], active: {}, blocked: [], completed: 0, failed: 0, ...saved[storageKey] }))
    .catch(error => {
      statePromise = null;
      throw error;
    });
}

const save = queue => chrome.storage.local.set({ [storageKey]: queue });
const queueKey = job => (job.platform || media.defaultPlatform) + ":" + job.key;

function normalise(file, settings, platform) {
  const kind = file?.kind;
  if (!kinds.has(kind) || !Array.isArray(file.urls)) return null;
  const bili = platform === "bilibili";
  const web = platform === "web";
  const isTrack = kind === "video" || kind === "audio";
  const urls = [...new Set(file.urls.slice(0, 5).map(url => media.mediaUrl(url, platform)))]
    .filter(url => url && (web ? kind === "video" && file.webFormat : bili && isTrack ? media.isBiliTrackUrl(url) :
      !media.isSegment(url) && (!["video", "motion"].includes(kind) || !media.isAudioUrl(url))))
    .slice(0, 3);
  if (!urls.length) return null;
  const audioUrls = bili && kind === "video" && Array.isArray(file.audioUrls) ?
    [...new Set(file.audioUrls.slice(0, 5).map(url => media.mediaUrl(url, platform)))]
      .filter(url => url && media.isBiliTrackUrl(url)).slice(0, 3) : [];
  if (bili && file.audioUrls?.length && !audioUrls.length) return null;
  const number = Number.isInteger(file.number) && file.number > 0 && file.number <= 120 ? file.number : 0;
  const work = { id: file.id, title: file.title, author: file.author, platform, partGroup: file.partGroup };
  const stem = media.filename(work, kind, number, settings.naming);
  const key = JSON.stringify([settings.folderId, stem, kind, number, file.id,
    kind === "video" ? file.quality : "", media.isWorkId(file.id, platform) ? "" : urls[0]]);
  const job = { urls, audioUrls, platform, kind, stem, key, folderId: settings.folderId, attempt: 0, added: Date.now() };
  if (web) job.webFormat = file.webFormat;
  if (web && file.quality) job.webQuality = file.quality;
  return job;
}

function settle(queue, job, error = "", saved) {
  if (!error) {
    queue.completed++;
    queue.lastSaved = saved;
  } else if (retryable.test(error) && job.attempt + 1 < Math.max(job.urls.length, job.audioUrls?.length || 0)) {
    queue.waiting.unshift({ ...job, attempt: job.attempt + 1, launched: undefined, existingId: undefined });
  } else if (error !== "USER_CANCELED") {
    queue.failed++;
    queue.lastError = error;
  }
}

async function updateAttention(queue) {
  const blocked = queue.blocked.length;
  await chrome.action.setBadgeBackgroundColor({ color: "#a83c62" });
  await chrome.action.setBadgeText({ text: blocked ? String(Math.min(99, blocked)) : "" });
  await refreshWebBadges(blocked).catch(() => {});
}

async function showConflictPopup() {
  if (!chrome.action.openPopup) return;
  try {
    const existing = await chrome.runtime.getContexts({ contextTypes: ["POPUP"] });
    if (!existing.length) await chrome.action.openPopup();
  } catch {
    // The toolbar badge still shows the conflict if Chrome cannot open the panel.
  }
}

function launchDisk(id, job) {
  const progress = { received: 0, total: 0 };
  transfers.set(id, progress);
  keepAlive ??= setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
  const saving = Date.now() - job.added > 6 * 60 * 60 * 1000
    ? Promise.resolve({ error: "SOURCE_EXPIRED" })
    : disk.receive(job, (received, total) => Object.assign(progress, { received, total }));
  saving.catch(() => ({ error: "FILE_FAILED" })).then(result => run(async () => {
    const queue = await state();
    delete queue.active[id];
    const removed = transfers.delete(id);
    if (removed && !transfers.size) {
      clearInterval(keepAlive);
      keepAlive = null;
    }
    const needsAttention = result.conflict || result.permission;
    const firstConflict = result.conflict && !queue.blocked.some(entry => entry.conflict);
    if (needsAttention) {
      queue.blocked.push({ id, job, conflict: result.conflict, permission: Boolean(result.permission) });
    } else settle(queue, job, result.error, { folderId: job.folderId, name: result.name });
    await save(queue);
    if (needsAttention) await updateAttention(queue);
    if (firstConflict) void showConflictPopup();
    await pump();
    if (!queue.waiting.length && !Object.keys(queue.active).length) await chrome.alarms.clear(alarm);
  }));
}

async function findLaunched(job) {
  if (!job.launched) return null;
  const items = await chrome.downloads.search({
    url: job.urls[job.attempt],
    startedAfter: new Date(job.launched - 100).toISOString(),
    orderBy: ["-startTime"], limit: 12,
  });
  return items.find(item => item.byExtensionId === chrome.runtime.id && item.id !== job.existingId) || null;
}

async function start(job) {
  if (Date.now() - job.added > 6 * 60 * 60 * 1000) return { error: "SOURCE_EXPIRED" };
  try {
    const url = job.urls[job.attempt];
    const id = await chrome.downloads.download({
      url, filename: job.stem + "." + media.extension(job.kind, url),
      saveAs: false, conflictAction: "uniquify",
    });
    return { id };
  } catch (error) {
    return { error: error.message || "DOWNLOAD_ERROR" };
  }
}

async function pump() {
  const queue = await state();
  if (!queue.waiting.length || Object.keys(queue.active).length >= limit) return;
  if (!(await chrome.alarms.get(alarm))) await chrome.alarms.create(alarm, { periodInMinutes: 1 });
  while (queue.waiting.length && Object.keys(queue.active).length < limit) {
    const activeUrls = new Set(Object.values(queue.active).map(job => job.urls[job.attempt] || job.urls[0]));
    const batch = queue.waiting.filter(job => {
      const url = job.urls[job.attempt] || job.urls[0];
      if (activeUrls.has(url)) return false;
      activeUrls.add(url);
      return true;
    }).slice(0, limit - Object.keys(queue.active).length);
    if (!batch.length) return;
    const local = batch.filter(job => job.folderId);
    if (local.length) {
      const toStart = local.map(job => ["disk:" + crypto.randomUUID(), job]);
      queue.waiting = queue.waiting.filter(job => !local.includes(job));
      for (const [id, job] of toStart) queue.active[id] = job;
      await save(queue);
      for (const [id, job] of toStart) launchDisk(id, job);
      continue;
    }

    const outcomes = await Promise.all(batch.map(async job => {
      const existing = await findLaunched(job);
      return existing ? { id: existing.id, existing } : { launch: true };
    }));
    if (outcomes.some(result => result.launch)) {
      for (const [index, result] of outcomes.entries()) {
        if (!result.launch) continue;
        const job = batch[index];
        const url = job.urls[job.attempt];
        const recent = await chrome.downloads.search({ url, orderBy: ["-startTime"], limit: 1 });
        job.existingId = recent[0]?.id;
        job.launched = Date.now();
      }
      await save(queue);
      await Promise.all(outcomes.map(async (result, index) => {
        if (result.launch) outcomes[index] = await start(batch[index]);
      }));
    }
    queue.waiting = queue.waiting.filter(job => !batch.includes(job));
    for (const [index, result] of outcomes.entries()) {
      const job = batch[index];
      if (result.error) settle(queue, job, result.error);
      else if (result.existing?.state === "complete") settle(queue, job, "", { downloadId: result.id });
      else if (result.existing?.state === "interrupted") settle(queue, job, result.existing.error || "INTERRUPTED");
      else queue.active[result.id] = job;
    }
    await save(queue);
  }
}

async function reconcile() {
  const queue = await state();
  const active = Object.entries(queue.active);
  const items = await Promise.all(active.map(([id, job]) =>
    job.folderId ? null : chrome.downloads.search({ id: Number(id) })));
  let changed = false;
  for (const [index, [id, job]] of active.entries()) {
    if (job.folderId) {
      if (transfers.has(id)) continue;
      delete queue.active[id];
      queue.waiting.unshift(job);
      changed = true;
      continue;
    }
    const [item] = items[index];
    if (item?.state === "in_progress") continue;
    delete queue.active[id];
    settle(queue, job, item?.state === "complete" ? "" : item?.error || "REMOVED", { downloadId: Number(id) });
    changed = true;
  }
  if (changed) await save(queue);
  await pump();
  if (!queue.waiting.length && !Object.keys(queue.active).length) await chrome.alarms.clear(alarm);
}

async function resumeAuthorized(queue, folderIds) {
  const granted = new Set();
  for (const id of folderIds) {
    const root = await folders.folder(id).catch(() => null);
    if (root && await root.queryPermission(folders.permission).catch(() => null) === "granted") granted.add(id);
  }
  const released = queue.blocked.filter(entry => entry.permission && granted.has(entry.job.folderId));
  if (released.length) {
    queue.blocked = queue.blocked.filter(entry => !released.includes(entry));
    queue.waiting.push(...released.map(entry => entry.job));
    await save(queue);
  }
  return granted.size > 0;
}

async function startup() {
  const queue = await state();
  const pending = new Set(queue.blocked.filter(entry => entry.permission).map(entry => entry.job.folderId));
  await resumeAuthorized(queue, pending);
  await updateAttention(queue);
  await reconcile();
}
chrome.runtime.onStartup.addListener(() => run(startup));
chrome.runtime.onInstalled.addListener(() => run(startup));
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) run(reconcile);
});

chrome.downloads.onChanged.addListener(delta => {
  const next = delta.state?.current;
  if (next !== "complete" && next !== "interrupted") return;
  run(async () => {
    const queue = await state();
    const job = queue.active[delta.id];
    if (!job) return;
    delete queue.active[delta.id];
    const invalid = invalidDownloads.delete(delta.id);
    settle(queue, job, invalid ? "SERVER_BAD_CONTENT" : next === "complete" ? "" : delta.error?.current || "INTERRUPTED",
      { downloadId: delta.id });
    await save(queue);
    await pump();
    if (!queue.waiting.length && !Object.keys(queue.active).length) await chrome.alarms.clear(alarm);
  });
});

chrome.downloads.onErased.addListener(() => run(reconcile));

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) return;
  state().then(queue => {
    const job = queue.active[item.id] || queue.waiting.find(file => file.launched && file.urls[file.attempt] === item.url);
    if (!job) return suggest();
    if (/^(?:text\/|application\/(?:json|(?:xhtml\+)?xml))/i.test(item.mime)) {
      invalidDownloads.add(item.id);
      chrome.downloads.cancel(item.id).catch(() => {});
      return suggest();
    }
    const ext = media.extension(job.kind, item.finalUrl || item.url, item.mime);
    suggest({ filename: job.stem + "." + ext, conflictAction: "uniquify" });
  }).catch(() => suggest());
  return true;
});

async function openCompletedFolder(platform) {
  // Resolve the destination from the completed job, never from a URL or a path supplied by the popup.
  const saved = platform === "youtube" ? (await youTubeStatus()).lastSaved : (await state()).lastSaved;
  if (!saved) return { error: "NO_DOWNLOAD" };
  if (Number.isInteger(saved.downloadId)) {
    chrome.downloads.show(saved.downloadId);
    return { opened: true };
  }
  const location = saved.folderId && (await folders.savedLocations(await folders.profiles())).get(saved.folderId);
  if (!location && !saved.folderPath) return { error: "INVALID_FOLDER" };
  const result = await chrome.runtime.sendNativeMessage(hostName, {
    action: "open-folder", folderPath: location?.path || saved.folderPath,
    folderName: location?.name, relativeName: saved.name,
  }).catch(() => ({ error: "HOST_NOT_READY" }));
  if (result?.opened && result.folderPath && location?.platforms.length && !location.path) {
    await folders.setPath(saved.folderId, result.folderPath, location.platforms[0]).catch(() => {});
  }
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url) return;
  const senderPage = new URL(sender.url);
  if (senderPage.protocol !== "chrome-extension:" || senderPage.hostname !== chrome.runtime.id ||
      !["/popup.html", "/settings.html"].includes(senderPage.pathname)) return;
  if (message?.type === "folder-authorized" && typeof message.folderId === "string") {
    run(async () => {
      const queue = await state();
      if (!await resumeAuthorized(queue, [message.folderId])) return false;
      await updateAttention(queue);
      return true;
    }).then(result => {
      reply(result);
      if (result) run(pump);
    }, () => reply(false));
    return true;
  }
  if (senderPage.pathname !== "/popup.html") return;
  if (message?.type === "enqueue-youtube") {
    (async () => {
      if (!Number.isInteger(message.tabId) || !media.isWorkId(message.videoId, "youtube")) return { changed: true };
      const tab = await chrome.tabs.get(message.tabId);
      if (media.youTubeId(tab.url) !== message.videoId) return { changed: true };
      return downloadYouTube(message.videoId, await folders.settings("youtube"));
    })().then(reply, () => reply(null));
    return true;
  }
  if (message?.type === "read-web") {
    readWebVideos(message.tabId, message.rescan === true, true).then(reply, () => reply(null));
    return true;
  }
  const web = message?.type === "enqueue-web";
  const platform = web ? "web" : media.platformId(message?.platform);
  if (message?.type === "open-completed-folder") {
    openCompletedFolder(platform).then(reply, () => reply({ error: "OPEN_FAILED" }));
    return true;
  }
  if (message?.type === "status") {
    run(async () => {
      const queue = await state();
      const entry = queue.blocked.find(item => item.conflict) || queue.blocked[0];
      const progress = [...transfers.values()];
      const settings = await folders.settings(platform);
      const native = platform === "youtube" ? await youTubeStatus() : null;
      return {
        canOpenFolder: Boolean((native || queue).lastSaved),
        waiting: queue.waiting.length, active: Object.keys(queue.active).length, completed: queue.completed, failed: queue.failed,
        lastError: queue.lastError, folderName: settings.name, folderPath: settings.path, batchQuality: settings.batchQuality,
        blocked: queue.blocked.length,
        attention: entry ? {
          id: entry.id, conflict: entry.conflict, folderId: entry.job.folderId, platform: entry.job.platform || media.defaultPlatform,
        } : null,
        percent: progress.length && progress.every(item => item.total)
          ? Math.min(100, Math.floor(100 * progress.reduce((sum, item) => sum + item.received, 0) /
            progress.reduce((sum, item) => sum + item.total, 0))) : null,
        ...(native ? {
          ...native, waiting: 0, lastError: native.lastError, folderPath: settings.path || "",
          folderName: settings.path ? settings.name : "Windows 下载文件夹",
        } : {}),
      };
    }).then(reply, () => reply(null));
    return true;
  }
  if (message?.type === "resolve-conflict") {
    run(async () => {
      const queue = await state();
      const entry = queue.blocked.find(item => item.id === message.id && item.conflict);
      if (!entry || !["cancel", "rename", "overwrite"].includes(message.action) ||
          (message.action === "overwrite" && !entry.conflict.canOverwrite)) return false;
      queue.blocked = queue.blocked.filter(item => item !== entry);
      if (message.action !== "cancel") {
        entry.job.decision = { action: message.action, path: entry.conflict.path };
        queue.waiting.unshift(entry.job);
      }
      await save(queue);
      await updateAttention(queue);
      return true;
    }).then(result => {
      reply(result);
      if (result) run(pump);
    }, () => reply(false));
    return true;
  }
  if (!web && (message?.type !== "enqueue" || !Array.isArray(message.files) || ["web", "youtube"].includes(platform))) return;
  if (!web && message.platform && message.platform !== platform) return;
  run(async () => {
    let files = message.files;
    if (web) {
      const page = await readWebVideos(message.tabId);
      const video = page && page.pageUrl === message.pageUrl ? page.videos.find(item => item.url === message.url) : null;
      if (!video) return { changed: true };
      const quality = message.quality || undefined;
      if (quality && (video.format !== "hls" || typeof quality !== "string" || !/^\d{1,5}:\d{1,3}$/.test(quality))) {
        return { changed: true };
      }
      files = [{ kind: "video", urls: [video.url], title: video.title, author: video.host, webFormat: video.format, quality }];
    }
    const settings = await folders.settings(platform);
    const root = settings.folderId && await folders.folder(settings.folderId);
    if (!root || await root.queryPermission(folders.permission) !== "granted") {
      return { needsFolder: true };
    }
    const queue = await state();
    const keys = new Set([...queue.waiting, ...Object.values(queue.active), ...queue.blocked.map(entry => entry.job)].map(queueKey));
    if (!keys.size) {
      queue.completed = queue.failed = 0;
      delete queue.lastSaved;
      queue.lastError = "";
    }
    let added = 0;
    for (const file of files.slice(0, capacity)) {
      if (keys.size >= capacity) break;
      if (file?.platform && file.platform !== platform) continue;
      const job = normalise(file, settings, platform);
      if (!job || keys.has(queueKey(job))) continue;
      keys.add(queueKey(job));
      queue.waiting.push(job);
      added++;
    }
    if (added) await save(queue);
    return { added, requested: files.length };
  }).then(result => {
    reply(result);
    if (result.added) run(pump);
  }, () => reply(null));
  return true;
});
