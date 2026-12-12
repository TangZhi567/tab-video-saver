import { describeHls } from "./hls-quality.js";

const media = globalThis.DouyinLocalMedia;
const cachePrefix = media.webStoragePrefix;
const videoLimit = 20;
const tabOperations = new Map();
let blockedDownloads;

function withTab(tabId, operation) {
  const task = (tabOperations.get(tabId) || Promise.resolve()).then(operation);
  const settled = task.catch(() => {});
  tabOperations.set(tabId, settled);
  void settled.then(() => {
    if (tabOperations.get(tabId) === settled) tabOperations.delete(tabId);
  });
  return task;
}

async function readSaved(tabId) {
  const key = media.webStorageKey(tabId);
  return (await chrome.storage.session.get(key))[key];
}

async function showBadge(tabId, count) {
  const blocked = blockedDownloads ?? Boolean(await chrome.action.getBadgeText({}));
  const text = count && !blocked ? String(count) : null;
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

export async function refreshWebBadges(blocked) {
  if (blockedDownloads === Boolean(blocked)) return;
  blockedDownloads = Boolean(blocked);
  const saved = await chrome.storage.session.get(null);
  await Promise.all(Object.keys(saved).filter(key => key.startsWith(cachePrefix)).map(key => {
    const tabId = Number(key.slice(cachePrefix.length));
    return withTab(tabId, async () => {
      const page = await readSaved(tabId);
      await showBadge(tabId, page?.count ?? page?.videos.length);
    });
  }));
}

async function activeWebTab(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return media.platformForUrl(tab?.url) === "web" ? tab : null;
}

function displayTitle(candidate, tab) {
  if (candidate.title) return candidate.title;
  const filename = new URL(candidate.url).pathname.split("/").pop();
  if (filename && candidate.format !== "hls") {
    try {
      const stem = decodeURIComponent(filename).replace(/\.[a-z0-9]{2,5}$/i, "").trim();
      if (stem.length > 3 && stem.length <= 70) return stem;
    } catch {
      // Use the page title if the filename cannot be decoded.
    }
  }
  return tab.title?.trim().slice(0, 150) || "网页视频";
}

async function record(tabId, incoming, navigationUrl) {
  return withTab(tabId, async () => {
    const tab = await activeWebTab(tabId);
    const pageUrl = navigationUrl || media.webUrl(tab?.url);
    if (!pageUrl) return;
    const saved = await readSaved(tabId);
    const items = saved?.pageUrl === pageUrl ? saved.videos : [];
    const videos = new Map(items.map(item => [item.url, item]));
    for (const candidate of incoming) {
      const previous = videos.get(candidate.url);
      const format = candidate.format === "video" ? previous?.format || "video" : candidate.format;
      const updated = {
        url: candidate.url,
        format,
        title: candidate.title || previous?.title || "",
        resolution: candidate.resolution || previous?.resolution || 0,
        size: candidate.size || previous?.size || 0,
      };
      videos.set(candidate.url, updated);
    }
    const recent = [...videos.values()].slice(-videoLimit);
    if (saved?.pageUrl === pageUrl && JSON.stringify(items) === JSON.stringify(recent)) return;
    await chrome.storage.session.set({ [media.webStorageKey(tabId)]: { pageUrl, videos: recent } });
    await showBadge(tabId, recent.length);
  });
}

export async function readWebVideos(tabId, rescan = false, includeQuality = false) {
  let tab = await activeWebTab(tabId);
  if (!tab) return null;
  if (rescan) {
    await chrome.tabs.sendMessage(tabId, { type: "scan-web-video" }).catch(() => {});
    tab = await activeWebTab(tabId);
    if (!tab) return null;
  }
  const saved = await readSaved(tabId);
  const pageUrl = media.webUrl(tab.url);
  const videos = saved?.pageUrl === pageUrl ? saved.videos : [];
  const items = includeQuality ? await describeHls(videos) : videos;
  if (includeQuality && items.length !== (saved?.count ?? videos.length) && saved?.pageUrl === pageUrl) {
    await withTab(tabId, async () => {
      const latest = await readSaved(tabId);
      if (latest?.pageUrl !== pageUrl || JSON.stringify(latest.videos) !== JSON.stringify(videos)) return;
      await chrome.storage.session.set({ [media.webStorageKey(tabId)]: { ...latest, count: items.length } });
      await showBadge(tabId, items.length);
    });
  }
  return {
    pageUrl,
    videos: items.map(item => ({ ...item, title: displayTitle(item, tab), host: new URL(item.url).hostname })),
  };
}

const header = (details, name) => details.responseHeaders?.find(item => item.name.toLowerCase() === name)?.value || "";

chrome.webRequest.onHeadersReceived.addListener(details => {
  if (details.tabId < 0 || ![200, 206].includes(details.statusCode) || details.method !== "GET") return;
  if (details.documentLifecycle && details.documentLifecycle !== "active") return;
  const url = media.webUrl(details.url);
  const format = media.webVideoFormat(url, header(details, "content-type"));
  if (!format) return;
  const rangeSize = /\/(\d+)$/.exec(header(details, "content-range"))?.[1];
  const size = format === "hls" ? 0 : Number(rangeSize || (details.statusCode === 200 && header(details, "content-length"))) || 0;
  const navigationUrl = details.type === "main_frame" && media.platformForUrl(url) === "web" ? url : undefined;
  void record(details.tabId, [{ url, format, size }], navigationUrl).catch(() => {});
}, { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "other", "main_frame"] }, ["responseHeaders"]);

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "web-video-sources" || sender.id !== chrome.runtime.id ||
      !Number.isInteger(sender.tab?.id) || !media.webUrl(sender.url) || !Array.isArray(message.candidates)) return;
  const candidates = message.candidates.slice(0, 40).flatMap(candidate => {
    if (!candidate || typeof candidate.mime !== "string") return [];
    const url = media.webUrl(candidate.url);
    const resolution = Number.isInteger(candidate.resolution) && candidate.resolution > 0 && candidate.resolution <= 16384
      ? candidate.resolution : 0;
    const format = media.webVideoFormat(url, candidate.mime, resolution > 0);
    const title = typeof candidate.title === "string" ? candidate.title.trim().slice(0, 150) : "";
    return format ? [{ url, format, resolution, title }] : [];
  });
  if (!candidates.length) return;
  record(sender.tab.id, candidates).then(() => reply(true), () => reply(false));
  return true;
});

function clearTab(tabId, show) {
  void withTab(tabId, async () => {
    await chrome.storage.session.remove(media.webStorageKey(tabId));
    if (show) await showBadge(tabId, 0);
  }).catch(() => {});
}

chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId }) => {
  if (frameId === 0) clearTab(tabId, true);
});
chrome.webNavigation.onHistoryStateUpdated.addListener(({ tabId, frameId, url }) => {
  if (frameId !== 0) return;
  void withTab(tabId, async () => {
    const saved = await readSaved(tabId);
    if (saved && saved.pageUrl !== media.webUrl(url)) {
      await chrome.storage.session.remove(media.webStorageKey(tabId));
      await showBadge(tabId, 0);
    }
  }).catch(() => {});
});
chrome.tabs.onRemoved.addListener(tabId => clearTab(tabId, false));
