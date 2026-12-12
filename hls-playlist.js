const media = globalThis.DouyinLocalMedia;

function attributes(line) {
  return Object.fromEntries([...line.matchAll(/(?:^|,)\s*([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g)]
    .map(([, key, quoted, value]) => [key, quoted ?? value]));
}

function playlistUrl(value, base) {
  if (!value) return "";
  try {
    return media.webUrl(new URL(value, base).href);
  } catch {
    return "";
  }
}

export function parseManifest({ text, url, status }, selected = "") {
  const variants = new Map();
  const renditions = new Map();
  const lines = text.split(/\r?\n/);
  let stream, streamIndex;
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      streamIndex = index;
      stream = attributes(line.slice("#EXT-X-STREAM-INF:".length));
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const { TYPE, URI } = attributes(line.slice("#EXT-X-MEDIA:".length));
      const address = playlistUrl(URI, url);
      if (address && TYPE === "AUDIO") renditions.set(address, { kind: "audio" });
      if (address && TYPE === "SUBTITLES") renditions.set(address, { kind: "subtitles" });
    } else if (stream && line && !line.startsWith("#")) {
      const address = playlistUrl(line, url);
      const [width, height] = (stream.RESOLUTION || "").split("x");
      const resolution = media.streamResolution(width, height);
      const fps = media.streamFps(stream["FRAME-RATE"]);
      const codecs = stream.CODECS?.toLowerCase().split(",").map(codec => codec.trim());
      const audioOnly = codecs?.length && codecs.every(codec => /^(?:mp4a|ac-3|ec-3|opus|flac|alac|mp3)(?:\.|$)/.test(codec));
      const key = resolution ? resolution + ":" + fps : "";
      if (selected && key !== selected) {
        // Keep the master playlist's audio groups, variables and relative paths intact.
        lines[streamIndex] = lines[index] = "";
      } else if (address) {
        variants.set(address, audioOnly && !resolution ? { kind: "audio" } : { kind: "video", resolution, fps, key });
      }
      stream = null;
    }
  }
  return { url, status, variants, renditions, filtered: selected && variants.size ? lines.join("\n") : "" };
}
