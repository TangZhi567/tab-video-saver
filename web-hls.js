import { Conversion, HLS_FORMATS, Input, Mp4OutputFormat, Output, StreamTarget, UrlSource } from "./vendor/mediabunny-1.66.5.mjs";

async function inspectPlaylist(response, required) {
  const reader = response.clone().body?.getReader();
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

export async function saveHls(url, writable, { signal, onWrite }) {
  const media = globalThis.DouyinLocalMedia;
  let rejectedSource;
  const source = new UrlSource(url, {
    requestInit: { credentials: "omit" },
    maxCacheSize: 8 * 1024 * 1024,
    getRetryDelay: () => null,
    handleUnhandledError: () => {},
    async fetchFn(resource, options) {
      const requestUrl = media.webUrl(resource instanceof Request ? resource.url : String(resource));
      if (!requestUrl) throw new Error("Unsupported HLS address");
      const response = await fetch(resource, options);
      if (!response.ok || !media.webUrl(response.url)) {
        void response.body?.cancel().catch(() => {});
        throw new Error("HLS source unavailable");
      }
      const mime = response.headers.get("content-type") || "";
      const required = requestUrl === url || media.webVideoFormat(response.url, mime) === "hls";
      const knownSegment = /^(?:video\/(?:mp4|mp2t)|audio\/(?:mp4|mpeg|aac))\b/i.test(mime);
      if (required || !knownSegment) {
        const error = await inspectPlaylist(response, required);
        if (error) {
          rejectedSource = error;
          void response.body?.cancel().catch(() => {});
          throw new Error(error);
        }
      }
      return response;
    },
  });
  const input = new Input({ source, formats: HLS_FORMATS });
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
