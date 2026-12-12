import { parseManifest } from "./hls-playlist.js";
import { BufferSource, CustomPathedSource, Conversion, HLS_FORMATS, Input, Mp4OutputFormat, Output, StreamTarget, UrlSource } from "./vendor/mediabunny-1.66.5.mjs";

async function inspectPlaylist(response, required, onPlaylist, body = response.clone().body) {
  const reader = body?.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (text.trimStart().length >= 7 && !text.trimStart().startsWith("#EXTM3U")) break;
      if (bytes > 1024 * 1024) return "SOURCE_UNSUPPORTED";
    }
    if (!text.trimStart().startsWith("#EXTM3U")) return required ? "SERVER_BAD_CONTENT" : "";
    onPlaylist?.(text, response.url);
    const keys = text.matchAll(/^#EXT-X-(?:SESSION-)?KEY\s*:(.*)$/gim);
    for (const [, properties] of keys) {
      if (!/(?:^|,)\s*METHOD=NONE\s*(?:,|$)/i.test(properties)) return "SOURCE_ENCRYPTED";
    }
    const isMaster = /^#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF)\s*:/im.test(text);
    if (response.status === 200 && !isMaster && !/^#EXT-X-ENDLIST\s*$/im.test(text)) return "SOURCE_LIVE";
    return "";
  } finally {
    void reader?.cancel().catch(() => {});
  }
}

async function fetchHls(resource, options, isPlaylist, onReject) {
  const failure = isPlaylist ? "NETWORK_PLAYLIST" : "NETWORK_SEGMENT";
  const response = await fetch(resource, options).catch(() => null);
  if (!response) {
    onReject?.(failure);
    return null;
  }
  if (!response.ok || !globalThis.DouyinLocalMedia.webUrl(response.url)) {
    void response.body?.cancel().catch(() => {});
    onReject?.([401, 403].includes(response.status) ? "SERVER_ACCESS_DENIED" : failure);
    return null;
  }
  return response;
}

export async function readHlsManifest(url, signal, onReject) {
  const response = await fetchHls(url, { credentials: "omit", signal }, true, onReject);
  if (!response) return null;
  let manifest;
  const status = await inspectPlaylist(response, true, (text, url) => { manifest = { text, url }; }, response.body);
  return manifest && { ...manifest, status };
}

function createHlsInput(url, onReject, { maxCacheSize = 8 * 1024 * 1024, playlist } = {}) {
  const media = globalThis.DouyinLocalMedia;
  let master = playlist;
  const options = {
    requestInit: { credentials: "omit" },
    maxCacheSize,
    getRetryDelay: () => null,
    handleUnhandledError: () => {},
    async fetchFn(resource, options) {
      const requestUrl = media.webUrl(resource instanceof Request ? resource.url : String(resource));
      if (!requestUrl) throw new Error("Unsupported HLS address");
      // Some CDNs send an invalid compressed response for ranged playlist requests.
      // Fetch the whole text playlist, but preserve byte ranges on media segments.
      const isPlaylist = requestUrl === url || master?.variants.has(requestUrl) ||
        master?.renditions.has(requestUrl) || media.webVideoFormat(requestUrl) === "hls";
      if (isPlaylist) {
        const headers = new Headers(options.headers);
        headers.delete("Range");
        options = { ...options, headers };
      }
      const response = await fetchHls(resource, options, isPlaylist, onReject);
      if (!response) throw new Error("HLS source unavailable");
      const mime = response.headers.get("content-type") || "";
      const required = isPlaylist || media.webVideoFormat(response.url, mime) === "hls";
      const knownSegment = /^(?:video\/(?:mp4|mp2t)|audio\/(?:mp4|mpeg|aac))\b/i.test(mime);
      if (required || !knownSegment) {
        const error = await inspectPlaylist(response, required, (text, url) => {
          if (!master && text.includes("#EXT-X-STREAM-INF:")) master = parseManifest({ text, url });
        });
        if (error) {
          onReject?.(error);
          void response.body?.cancel().catch(() => {});
          throw new Error(error);
        }
      }
      return response;
    },
  };
  const source = playlist
    ? new CustomPathedSource(playlist.url, ({ isRoot, path }) => isRoot
      ? new BufferSource(new TextEncoder().encode(playlist.filtered))
      : new UrlSource(path, options))
    : new UrlSource(url, options);
  return new Input({ source, formats: HLS_FORMATS });
}

export async function probeHlsMedia(url, signal) {
  signal.throwIfAborted();
  const input = createHlsInput(url, undefined, { maxCacheSize: 512 * 1024 });
  const abort = () => input.dispose();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return await input.getPrimaryAudioTrack() ? { kind: "audio" } : null;
    const [width, height] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight()]);
    return { kind: "video", resolution: globalThis.DouyinLocalMedia.streamResolution(width, height) };
  } finally {
    signal.removeEventListener("abort", abort);
    input.dispose();
  }
}

export async function saveHls(url, writable, { signal, onWrite, quality }) {
  let rejectedSource;
  const reject = error => { rejectedSource ??= error; };
  let playlist;
  if (quality) {
    const master = await readHlsManifest(url, signal, reject);
    if (!master) return rejectedSource || "SERVER_BAD_CONTENT";
    if (master.status) return master.status;
    playlist = parseManifest(master, quality);
    if (!playlist.filtered) return "SOURCE_EXPIRED";
  }
  const input = createHlsInput(url, reject, { playlist });
  const target = new StreamTarget(new WritableStream({
    async write(chunk) {
      signal.throwIfAborted();
      await writable.write(chunk);
      onWrite(chunk.position + chunk.data.length);
    },
  }), { chunked: true, chunkSize: 1024 * 1024 });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target });
  const abort = () => {
    input.dispose();
    void output.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const video = await input.getPrimaryVideoTrack();
    if (!video) return rejectedSource || "SOURCE_UNSUPPORTED";
    if (await video.isLive()) return "SOURCE_LIVE";
    const conversion = await Conversion.init({ input, output, tracks: "primary" });
    if (!conversion.isValid) return rejectedSource || "SOURCE_UNSUPPORTED";
    await conversion.execute();
    signal.throwIfAborted();
    await writable.close();
    return "";
  } catch (error) {
    if (rejectedSource) return rejectedSource;
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    input.dispose();
    if (output.state !== "finalized") await output.cancel().catch(() => {});
  }
}
