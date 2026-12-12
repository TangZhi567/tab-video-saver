import { parseManifest } from "./hls-playlist.js";
import { probeHlsMedia, readHlsManifest } from "./web-hls.js";

const manifests = new Map();
const tracks = new Map();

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
  const children = new Set();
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
    if (manifest.variants.size) {
      const variants = [...manifest.variants.values()].filter(item => item.kind === "video");
      if (!variants.length) {
        descriptions.set(url, { kind: "audio" });
        return;
      }
      for (const address of manifest.variants.keys()) children.add(address);
      for (const address of manifest.renditions.keys()) children.add(address);
      const qualities = [...new Map(variants.filter(item => item.key).map(item => [item.key, item])).values()]
        .sort((a, b) => b.resolution - a.resolution || b.fps - a.fps);
      descriptions.set(url, { kind: "master", qualities });
    }
  });
  // Only fold in URLs actually referenced by a master, never other videos with the same title.
  const visible = videos.filter(item => item.format !== "hls" || descriptions.has(item.url) ||
    !children.has(item.url) && !children.has(addresses.get(item.url)?.url));
  await parallel(visible.filter(item => item.format === "hls"), async ({ url }) => {
    if (descriptions.has(url) || addresses.get(url)?.status !== "" || deadline.aborted) return;
    const track = await cached(tracks, url, () => probeHlsMedia(url, deadline));
    if (track) descriptions.set(url, track);
  });
  return visible.filter(item => descriptions.get(item.url)?.kind !== "audio").map(item => {
    const hls = descriptions.get(item.url);
    return hls ? { ...item, hls, resolution: hls.resolution || item.resolution } : item;
  });
}
