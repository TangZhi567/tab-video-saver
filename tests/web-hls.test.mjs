import assert from "node:assert/strict";
import test from "node:test";
import "../media.js";
import { saveHls } from "../web-hls.js";

const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=330000,RESOLUTION=2048x858,FRAME-RATE=25,CODECS="avc1.42C01E"
variant
`;
const variant = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXTINF:4,
video.ts
#EXT-X-ENDLIST
`;

for (const quality of ["", "858:25"]) {
  test(`HLS requests whole playlists and ranged media (${quality || "auto"})`, async t => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const path = new URL(url).pathname;
      const range = new Headers(options.headers).get("Range");
      requests.push({ path, range });
      // Stop at the first segment so the test needs no media files or network access.
      if (path === "/video.ts") throw new TypeError("Offline");
      const response = new Response(path === "/index.m3u8" ? master : variant, {
        headers: { "Content-Type": "application/x-mpegURL" },
      });
      Object.defineProperty(response, "url", { value: String(url) });
      return response;
    });
    const error = await saveHls("https://example.invalid/index.m3u8", {}, {
      quality, signal: AbortSignal.timeout(5000), onWrite: () => {},
    });
    assert.equal(error, "NETWORK_SEGMENT");
    assert.deepEqual(requests.slice(0, 2), [
      { path: "/index.m3u8", range: null },
      { path: "/variant", range: null },
    ]);
    assert.equal(requests[2].path, "/video.ts");
    assert.match(requests[2].range, /^bytes=/);
  });
}
