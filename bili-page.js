(() => {
  const media = globalThis.DouyinLocalMedia;
  if (globalThis.tabVideoSaverBilibiliV2) return;
  globalThis.tabVideoSaverBilibiliV2 = true;
  const api = "https://api.bilibili.com";
  const platform = "bilibili";
  const detailCache = new Map();
  const playCache = new Map();
  const nativeFetch = window.fetch;
  const recentRequests = new Map();

  function currentRoute() {
    const id = /^\/video\/((?:BV[A-Za-z0-9]{10}|av\d{1,20}))(?:\/|$)/i.exec(location.pathname)?.[1];
    if (!id) return null;
    const page = Number(new URLSearchParams(location.search).get("p")) || 1;
    return { id, page };
  }

  const matches = (video, id) => video?.bvid === id || "av" + video?.aid === id.toLowerCase();
  const candidates = item => [...new Set([
    item?.baseUrl, item?.base_url, item?.url, ...(Array.isArray(item?.backupUrl) ? item.backupUrl : []),
    ...(Array.isArray(item?.backup_url) ? item.backup_url : []),
  ].map(url => media.mediaUrl(url, platform)).filter(url => url && media.isBiliTrackUrl(url)))].slice(0, 3);

  function playData(response) {
    if (response?.code && response.code !== 0) return null;
    const data = response?.data || response;
    return data?.dash || data?.durl ? data : null;
  }

  function rememberPlay(url, response) {
    const cid = url.searchParams.get("cid");
    const data = playData(response);
    if (!cid || !data) return;
    const previous = playCache.get(cid);
    if (previous?.data.dash?.video?.length > data.dash?.video?.length || previous?.data.dash && !data.dash) return;
    playCache.set(cid, { data, timestamp: Date.now() });
    if (playCache.size > 120) playCache.delete(playCache.keys().next().value);
  }

  function playRequest(value) {
    try {
      const url = new URL(value?.url || value, location.origin);
      return url.origin === api && /^\/x\/player\/(?:wbi\/)?playurl\/?$/.test(url.pathname) ? url : null;
    } catch {
      return null;
    }
  }

  window.fetch = function (...args) {
    const result = nativeFetch.apply(this, args);
    const url = playRequest(args[0]);
    if (url) result.then(response => response.ok &&
      response.clone().json().then(data => rememberPlay(url, data))).catch(() => {});
    return result;
  };
  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, value, ...rest) {
    const result = nativeOpen.call(this, method, value, ...rest);
    const url = playRequest(value);
    if (url) this.addEventListener("load", () => {
      try {
        if (this.status >= 200 && this.status < 300) {
          rememberPlay(url, this.responseType === "json" ? this.response : JSON.parse(this.responseText));
        }
      } catch {
        // Some player responses are not JSON.
      }
    }, { once: true });
    return result;
  };

  async function request(path, params) {
    const url = new URL(path, api);
    url.search = new URLSearchParams(params);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5400);
    try {
      const response = await nativeFetch(url, { credentials: "include", signal: controller.signal });
      if (!response.ok) return null;
      const json = await response.json();
      return json?.code === 0 ? json.data : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function detail(route) {
    const video = window.__INITIAL_STATE__?.videoData;
    if (matches(video, route.id) && video.pages?.length) return video;
    if (!detailCache.has(route.id)) {
      const params = route.id.toLowerCase().startsWith("av") ? { aid: route.id.slice(2) } : { bvid: route.id };
      const data = await request("/x/web-interface/view", params);
      if (data && matches(data, route.id)) {
        detailCache.set(route.id, data);
        if (detailCache.size > 30) detailCache.delete(detailCache.keys().next().value);
      }
    }
    return detailCache.get(route.id);
  }

  async function play(route, video, part) {
    const cid = String(part.cid);
    const cached = playCache.get(cid);
    const initialState = window.__INITIAL_STATE__;
    if (cached && Date.now() - cached.timestamp < 10 * 60 * 1000) return cached.data;
    if (matches(initialState?.videoData, route.id) &&
        String(initialState.cid || initialState.videoData.cid) === cid) {
      const initial = playData(window.__playinfo__);
      if (initial) return initial;
    }
    if (Date.now() - (recentRequests.get(cid) || 0) < 5000) return null;
    recentRequests.set(cid, Date.now());
    if (recentRequests.size > 120) recentRequests.delete(recentRequests.keys().next().value);
    const data = await request("/x/player/playurl", { bvid: video.bvid, cid, qn: 120, fnval: 144, fnver: 0, fourk: 1 });
    if (playData(data)) playCache.set(cid, { data, timestamp: Date.now() });
    return data;
  }

  function makeWork(video, part, play) {
    const multi = video.pages.length > 1;
    const bvid = video.bvid;
    const index = part.page || video.pages.indexOf(part) + 1;
    const audioTracks = play?.dash?.audio || [];
    const audio = audioTracks.filter(item => !item.codecs || item.codecs.startsWith("mp4a"))
      .sort((a, b) => b.bandwidth - a.bandwidth).map(candidates).find(urls => urls.length) || [];
    const options = [];
    const expectsAudio = audioTracks.length || play?.dash?.dolby?.audio?.length || play?.dash?.flac?.audio;
    const streams = expectsAudio && !audio.length ? [] : play?.dash?.video || [];
    for (const stream of streams) {
      if (stream.drm || stream.drm_type || stream.isDrm || !/^(?:avc[13]|hev1|hvc1|av01)/i.test(stream.codecs || "")) continue;
      const urls = candidates(stream);
      if (!urls.length) continue;
      options.push({
        resolution: media.streamResolution(stream.width, stream.height),
        fps: media.streamFps(stream.frameRate ?? stream.frame_rate),
        codec: !stream.codecs.startsWith("avc"),
        bitrate: Number(stream.bandwidth) || 0,
        urls, audioUrls: audio,
      });
    }
    if (!options.length && play?.durl?.length === 1) {
      const urls = candidates(play.durl[0]);
      if (urls.length) options.push({ resolution: 0, fps: 0, codec: false, bitrate: 0, urls });
    }
    const title = String(video.title || "哔哩哔哩视频");
    const partName = String(part.part || "").trim();
    const cover = media.mediaUrl(part.first_frame || video.pic, platform) || media.mediaUrl(video.pic, platform);
    return {
      id: multi ? `${bvid}-P${index}` : bvid,
      title: multi ? `P${index}-${partName || title}`.slice(0, 150) : title.slice(0, 150),
      author: String(video.owner?.name || "").slice(0, 60),
      cover: cover ? [cover] : [], audio, variants: media.qualityVariants(options), album: [],
    };
  }

  async function readParts(route, video, requested, preferred) {
    if (requested !== video.bvid || video.pages.length < 2) return null;
    const parts = video.pages.slice(0, 500);
    const works = new Map();
    let available = 0;
    const until = Date.now() + 15600;
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(3, parts.length) }, async () => {
      while (index < parts.length && Date.now() < until) {
        const position = index++;
        const part = parts[position];
        const work = makeWork(video, part, await play(route, video, part));
        if (work.variants.length) {
          available++;
          const selected = media.batchWork(work, preferred);
          if (!selected) continue;
          const { id, title, author, variants, album } = selected;
          works.set(position, { id, title, author, variants, album });
        }
      }
    }));
    return {
      id: video.bvid, title: video.title, count: video.pages.length,
      available, skippedQuality: available - works.size, complete: available === video.pages.length,
      works: [...works.keys()].sort((a, b) => a - b).map(key => works.get(key)),
    };
  }

  window.addEventListener(media.readEvent, event => {
    if (typeof event.detail !== "string" || event.detail.length > 180) return;
    const [nonce, action, id, preferred] = event.detail.split("|");
    const send = data => window.dispatchEvent(new CustomEvent(media.mediaEvent, {
      detail: JSON.stringify({ nonce, ...data }),
    }));
    const route = currentRoute();
    const empty = { current: null, parts: null, author: [] };
    (async () => {
      const video = route && await detail(route);
      if (!video?.pages?.length || !media.isBiliId(video.bvid)) return send(empty);
      if (action === "parts") {
        const partsResult = await readParts(route, video, id, preferred);
        return send({ partsResult: currentRoute()?.id === route.id ? partsResult : null });
      }
      if (action) return;
      const part = video.pages.find(item => Number(item.page) === route.page) || video.pages[route.page - 1];
      if (!part) return send(empty);
      const current = makeWork(video, part, await play(route, video, part));
      if (currentRoute()?.id !== route.id || currentRoute()?.page !== route.page) return send(empty);
      const parts = video.pages.length > 1 ? { id: video.bvid, count: video.pages.length } : null;
      send({ ...empty, current, parts });
    })().catch(() => send(empty));
  });
})();
