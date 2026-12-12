import { probeHlsMedia, readHlsManifest } from "./web-hls.js";

const media = globalThis.DouyinLocalMedia;
const manifests = new Map();
const tracks = new Map();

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

function parseManifest({ text, url, status }) {
  const variants = new Map();
  const renditions = new Map();
  let stream;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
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
      if (address) variants.set(address, audioOnly && !resolution ? { kind: "audio" } : { kind: "video", resolution, fps });
      stream = null;
    }
  }
  return { url, status, variants, renditions };
}

function cached(cache, url, load) {
  const hit = cache.get(url);
  if (hit && Date.now() < hit.expires) return hit.result;
  const entry = { expires: Date.now() + 120000 };
  entry.result = load().catch(() => null).then(result => {
    if (!result) entry.expires = Date.now() + 10000;
    return result;
  });
  cache.delete(url);
  cache.set(url, entry);
  if (cache.size > 80) cache.delete(cache.keys().next().value);
  return entry.result;
}

async function parallel(items, operation) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    while (index < items.length) await operation(items[index++]);
  }));
}

export async function describeHls(videos) {
  const candidates = videos.filter(item => item.format === "hls");
  if (!candidates.length) return videos;
  const descriptions = new Map();
  const links = new Map();
  const addresses = new Map();
  const deadline = AbortSignal.timeout(3200);
  await parallel(candidates, async ({ url }) => {
    if (deadline.aborted) return;
    const manifest = await cached(manifests, url, async () => {
      const result = await readHlsManifest(url, deadline);
      return result && parseManifest(result);
    });
    if (!manifest) return;
    addresses.set(url, manifest);
    for (const [address, details] of [...manifest.renditions, ...manifest.variants]) {
      const previous = links.get(address);
      if (!previous || details.resolution > (previous.resolution || 0)) links.set(address, details);
    }
    if (manifest.variants.size) {
      const variants = [...manifest.variants.values()].filter(item => item.resolution)
        .sort((a, b) => b.resolution - a.resolution || b.fps - a.fps);
      const qualities = [...new Set(variants.map(item => media.qualityLabel(item.resolution, item.fps)))];
      descriptions.set(url, { kind: "master", qualities });
    }
  });
  await parallel(candidates, async ({ url }) => {
    if (descriptions.has(url)) return;
    const manifest = addresses.get(url);
    const linked = links.get(url) || links.get(manifest?.url);
    const needsProbe = !linked || linked.kind === "video" && !linked.resolution;
    if (needsProbe && manifest?.status === "" && !deadline.aborted) {
      const track = await cached(tracks, url, () => probeHlsMedia(url, deadline));
      if (track) {
        descriptions.set(url, { ...linked, ...track });
        return;
      }
    }
    if (linked) descriptions.set(url, linked);
  });
  return videos.map(item => {
    const hls = descriptions.get(item.url);
    return hls ? { ...item, hls, resolution: hls.resolution || item.resolution } : item;
  });
}
