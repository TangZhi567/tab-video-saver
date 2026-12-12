(() => {
  "use strict";

  const media = globalThis.DouyinLocalMedia;
  if (globalThis.tabVideoSaverDouyinV2) return;
  globalThis.tabVideoSaverDouyinV2 = true;
  const cache = new Map();
  const posts = new Map();
  const parsedScripts = new WeakSet();
  const parsedChunks = new WeakSet();
  const sourceOwners = new WeakMap();
  const playerSelector = "#sliderVideo, xg-player, .xgplayer";
  const workLinks = 'a[href*="/video/"],a[href*="/note/"],a[href*="/slides/"]';
  const workCards = '[href*="/video/"],[href*="/note/"],[href*="/slides/"],[data-aweme-id]';

  function remember(work) {
    const old = cache.get(work.id);
    const merged = old ? {
      ...work,
      title: work.title === "抖音作品" ? old.title : work.title,
      author: work.author || old.author,
      authorId: work.authorId || old.authorId,
      cover: work.cover.length ? work.cover : old.cover,
      audio: work.audio.length ? work.audio : old.audio,
      album: work.album.length >= old.album.length ? work.album : old.album,
      variants: work.album.length || old.album.length ? [] : work.variants.length >= old.variants.length ? work.variants : old.variants,
    } : work;
    cache.delete(work.id);
    cache.set(work.id, merged);
    if (cache.size > 550) cache.delete(cache.keys().next().value);
    return merged;
  }

  const skipKeys = /^(?:return|child|sibling|alternate|stateNode|_owner|_store|ref|target|parent|ownerDocument|dom|ctx|context|style|dispatch|queue|dependencies|memoizedState)$/;

  function collect(root, { limit = 12500, depth = 15, expected = "" } = {}) {
    const stack = [{ value: root, depth }];
    const seen = new WeakSet();
    const found = new Map();
    while (stack.length && limit-- > 0) {
      const entry = stack.pop();
      let value = entry.value;
      if (typeof value === "string" && entry.depth > 0) {
        value = parseText(value);
      }
      if (!value || typeof value !== "object" || value instanceof Node || seen.has(value)) continue;
      seen.add(value);
      const direct = media.readWork(value);
      if (direct) {
        const work = remember(direct);
        found.set(work.id, work);
        if (expected === work.id) return found;
        continue;
      }
      if (entry.depth === 0) continue;
      const keys = Object.keys(value).filter(key => !skipKeys.test(key)).slice(0, Array.isArray(value) ? 350 : 100);
      for (let index = keys.length - 1; index >= 0; index--) {
        const next = Object.getOwnPropertyDescriptor(value, keys[index])?.value;
        if (next && (typeof next === "object" || (typeof next === "string" && /^(?:\s*[{\[]|%7B|%5B)/i.test(next)))) {
          stack.push({ value: next, depth: entry.depth - 1 });
        }
      }
    }
    return found;
  }

  function parseText(input) {
    if (typeof input !== "string" || input.length > 5500000) return null;
    let value = input.trim();
    if (/^%[57]/i.test(value)) {
      try { value = decodeURIComponent(value); } catch { return null; }
    }
    if (!/^[{\[]/.test(value)) return null;
    try { return JSON.parse(value); } catch { return null; }
  }

  function scanChunk(chunk) {
    if (typeof chunk !== "string" || chunk.length > 5500000) return;
    const json = parseText(chunk);
    if (json) {
      collect(json);
      return;
    }
    for (const line of chunk.split("\n").slice(0, 1200)) {
      const raw = line.replace(/^\s*[\da-f]+:[A-Z]?(?=[{\["%])/i, "");
      const embedded = raw.startsWith('"') ? parseString(raw) : raw;
      const value = parseText(embedded);
      if (value) collect(value);
    }
  }

  function parseString(raw) {
    try { return JSON.parse(raw); } catch { return ""; }
  }

  function hydration() {
    for (const state of [window.__INITIAL_STATE__, window._ROUTER_DATA, window.__UNIVERSAL_DATA_FOR_REHYDRATION__]) {
      if (state && typeof state === "object" && !parsedChunks.has(state)) {
        parsedChunks.add(state);
        collect(state);
      }
    }
    for (const name of ["__pace_f", "__next_f"]) {
      const chunks = window[name];
      if (!Array.isArray(chunks)) continue;
      let parts = [];
      for (const chunk of chunks.slice(-350)) {
        if (!Array.isArray(chunk) || parsedChunks.has(chunk)) continue;
        parsedChunks.add(chunk);
        parts.push(typeof chunk[1] === "string" ? chunk[1] : "");
      }
      if (parts.length) scanChunk(parts.join(""));
    }
    for (const script of document.querySelectorAll('script#RENDER_DATA, script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script[type="application/json"], script:not([src])')) {
      if (parsedScripts.has(script)) continue;
      const raw = script.textContent?.trim();
      if (!raw) continue;
      parsedScripts.add(script);
      if (raw.length > 5500000) continue;
      if (script.type === "application/json" || script.id === "RENDER_DATA") {
        scanChunk(raw);
        continue;
      }
      const state = /(?:_ROUTER_DATA|__INITIAL_STATE__|__UNIVERSAL_DATA_FOR_REHYDRATION__)\s*=\s*([\s\S]+)/.exec(raw)?.[1];
      if (state) scanChunk(state.replace(/;\s*$/, ""));
    }
  }

  // Index only metadata responses the page already requested.
  function responseUrl(value) {
    try {
      const url = new URL(typeof value === "string" ? value : value?.url || value, location.href);
      return url.origin === location.origin && /^\/aweme\/v1\/web\/(?!mix\/)/.test(url.pathname) &&
        /(?:\/aweme\/|\/feed\/|\/tab\/feed\/|\/search\/|\/channel\/)/.test(url.pathname.slice("/aweme/v1/web".length)) ? url : null;
    } catch {
      return null;
    }
  }

  function readResponse(url, data) {
    const found = collect(data);
    if (!/\/aweme\/post\/?$/.test(url.pathname)) return;
    const authorId = url.searchParams.get("sec_user_id") || "";
    if (!authorId) return;
    for (const work of found.values()) {
      if (work.authorId && work.authorId !== authorId) continue;
      posts.set(work.id, authorId);
      if (posts.size > 550) posts.delete(posts.keys().next().value);
    }
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = originalFetch.apply(this, args);
    const url = responseUrl(args[0]);
    if (url) result.then(response => {
      if (response.ok && !/^[1-9]\d{7,}$/.test(response.headers.get("content-length") || "")) {
        return response.clone().json().then(data => readResponse(url, data));
      }
    }).catch(() => {});
    return result;
  };

  const xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, value, ...rest) {
    const result = xhrOpen.call(this, method, value, ...rest);
    const url = responseUrl(value);
    if (url) this.addEventListener("load", () => {
      try {
        if (this.status < 200 || this.status >= 300) return;
        const data = this.responseType === "json" ? this.response : parseText(this.responseText);
        if (data) readResponse(url, data);
      } catch {
        // The page may choose a binary response format.
      }
    }, { once: true });
    return result;
  };

  function visibleArea(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 110 || rect.height < 100 || element.closest('[hidden],[aria-hidden="true"]')) return 0;
    const css = getComputedStyle(element);
    if (css.visibility === "hidden" || css.display === "none" || css.opacity === "0") return 0;
    const width = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0));
    const height = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
    return width * height;
  }

  function activePlayers(route) {
    if (!route.id && !route.feed) return [];
    return [...document.querySelectorAll("video, xg-player, .xgplayer")].slice(0, 100).flatMap(element => {
      const video = element.matches("video") ? element : null;
      const wrapper = element.closest(playerSelector) || element;
      if (wrapper.matches("a") || wrapper.closest(workLinks)) return [];
      const area = visibleArea(element);
      if (area < 16000) return [];
      return [{ element, wrapper, video, score: area * (video && !video.paused ? 2 : 1) }];
    }).sort((a, b) => b.score - a.score).slice(0, 4);
  }

  function fromPlayer(element, expected) {
    let node = element;
    let fiber;
    const props = new Set();
    for (let level = 0; node && !fiber && level < 9; level++, node = node.parentElement) {
      const propsKey = Object.keys(node).find(key => key.startsWith("__reactProps$"));
      const fiberKey = Object.keys(node).find(key => key.startsWith("__reactFiber$"));
      if (propsKey) props.add(node[propsKey]);
      fiber = node[fiberKey];
    }
    for (let i = 0; fiber && i < 15; i++, fiber = fiber.return) {
      props.add(fiber.memoizedProps);
    }
    for (const value of props) {
      const found = collect(value, { limit: 350, depth: 5, expected });
      if (expected && found.has(expected)) return found.get(expected);
      if (!expected && found.size === 1) return found.values().next().value;
    }
    return null;
  }

  function currentWork(route) {
    const players = activePlayers(route);
    const pagePlayer = window.player;
    const playerVideo = pagePlayer?.video;
    const playerRoot = pagePlayer?.root || playerVideo;
    const playerWork = media.readWork(pagePlayer?.config?.awemeInfo);
    if (playerWork && (playerWork.id === route.id ||
        (!route.id && route.feed && playerRoot instanceof Element && visibleArea(playerRoot) > 16000))) {
      const found = remember(playerWork);
      if (media.primary(found).length) return found;
    }
    let fallback = route.id ? cache.get(route.id) : null;
    if (fallback && media.primary(fallback).length) return fallback;
    for (const { element, wrapper, video } of players) {
      const found = fromPlayer(element, route.id);
      if (found && media.primary(found).length) return found;
      if (found) fallback = found;
      // Only use a DOM source attached to the active player. A blob cannot be saved as the source file.
      const urls = media.urls(video?.currentSrc, video?.src, video?.querySelector("source[src]")?.src)
        .filter(url => !media.isSegment(url) && !media.isAudioUrl(url));
      if (!urls.length) continue;
      const anchor = wrapper.closest(workLinks) || wrapper.querySelector(workLinks);
      const observedId = anchor ? media.route(anchor.href).id : "";
      if (route.id && observedId && observedId !== route.id) continue;
      const owner = sourceOwners.get(video);
      const playerUsesVideo = video === playerVideo || playerRoot instanceof Element && playerRoot.contains(video);
      if (route.id && !found && ((route.profile && observedId !== route.id) ||
          (playerUsesVideo && playerWork && playerWork.id !== route.id) ||
          (owner?.url === urls[0] && owner.id !== route.id))) continue;
      if (route.id) sourceOwners.set(video, { url: urls[0], id: route.id });
      const poster = media.urls(video?.poster);
      const resolution = urls[0] === video?.currentSrc ? media.streamResolution(video.videoWidth, video.videoHeight) : 0;
      const pageTitle = document.title.replace(/\s*[·|｜-]\s*抖音.*$/, "").trim();
      return {
        id: found?.id || route.id || observedId,
        title: (found?.title || (route.id && !route.profile ? pageTitle : "") || "当前视频").slice(0, 150),
        author: found?.author || "", authorId: found?.authorId || "",
        variants: [{ label: media.qualityLabel(resolution, 0), resolution, fps: 0, urls }],
        album: [], cover: found?.cover.length ? found.cover : poster,
        audio: found?.audio || [],
      };
    }
    return fallback || null;
  }

  function authorWorks(route) {
    if (!route.profile) return [];
    const cards = [...document.querySelectorAll(workCards)].slice(0, 650);
    const ids = new Set();
    let inspected = 0;
    for (const card of cards) {
      const id = card.getAttribute("data-aweme-id") || media.route(card.getAttribute("href") || location.href).id;
      if (!media.isId(id) || ids.has(id)) continue;
      ids.add(id);
      if (!cache.has(id) && inspected < 40) {
        inspected++;
        fromPlayer(card, id);
      }
    }
    return [...new Set([...ids, ...posts.keys()])].flatMap(id => {
      const work = cache.get(id);
      if (!work || !media.primary(work).length) return [];
      if (route.profile === "self" ? !ids.has(id) :
        (work.authorId || posts.get(id)) !== route.profile) return [];
      return [work];
    }).slice(0, 150);
  }

  function send(detail) {
    window.dispatchEvent(new CustomEvent(media.mediaEvent, { detail: JSON.stringify(detail) }));
  }

  window.addEventListener(media.readEvent, event => {
    if (typeof event.detail !== "string" || event.detail.length > 180 || event.detail.includes("|")) return;
    const route = media.route(location.href);
    try { hydration(); } catch { /* Metadata sources may change while the player is loading. */ }
    let current = null;
    let author = [];
    try { current = currentWork(route); } catch { /* Retry when the player is ready. */ }
    try { author = authorWorks(route); } catch { /* The author list is optional. */ }
    send({ nonce: event.detail, current, author, profile: route.profile });
  });
})();
