import { combineBiliTracks } from "./bili-mux.js";
import { saveHls } from "./web-hls.js";

globalThis.DouyinDisk = (() => {
  const media = globalThis.DouyinLocalMedia;
  const folders = globalThis.DouyinFolders;
  let biliRule;

  function biliReferrer() {
    return biliRule ??= chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1],
      addRules: [{
        id: 1,
        action: { type: "modifyHeaders", requestHeaders: [{
          header: "referer", operation: "set", value: media.platforms.bilibili.site + "/",
        }] },
        condition: {
          initiatorDomains: [chrome.runtime.id],
          requestDomains: media.biliHosts,
          resourceTypes: ["xmlhttprequest"],
        },
      }],
    }).catch(error => {
      biliRule = null;
      throw error;
    });
  }

  async function entry(parent, name) {
    try {
      return await parent.getFileHandle(name);
    } catch (error) {
      if (error.name === "NotFoundError") return null;
      if (error.name === "TypeMismatchError") return "directory";
      throw error;
    }
  }

  async function formatFromHeader(response) {
    const reader = response.clone().body.getReader();
    const prefix = new Uint8Array(64);
    let length = 0;
    try {
      while (length < prefix.length) {
        const { value, done } = await reader.read();
        if (done) break;
        const bytes = value.subarray(0, prefix.length - length);
        prefix.set(bytes, length);
        length += bytes.length;
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
    const decoder = new TextDecoder();
    const signature = offset => decoder.decode(prefix.subarray(offset, offset + 4));
    if (signature(4) === "ftyp") return signature(8) === "qt  " ? "mov" : "mp4";
    if (signature(0) === "OggS") return "ogv";
    if (signature(0) === "RIFF" && signature(8) === "AVI ") return "avi";
    if (prefix[0] === 0x1a && prefix[1] === 0x45 && prefix[2] === 0xdf && prefix[3] === 0xa3) {
      return decoder.decode(prefix.subarray(0, length)).includes("webm") ? "webm" : "mkv";
    }
    return "";
  }

  async function receive(job, progress) {
    const root = await folders.folder(job.folderId);
    if (!root || await root.queryPermission(folders.permission) !== "granted") return { permission: true };

    const controller = new AbortController();
    let timer;
    const resetTimeout = delay => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), delay);
    };
    let fetching = true;
    try {
      const isBili = job.platform === "bilibili";
      if (isBili) await biliReferrer();
      const mux = Boolean(job.audioUrls?.length);
      const hls = job.platform === "web" && job.webFormat === "hls";
      resetTimeout(22000);
      const url = job.urls[job.attempt] || job.urls[0];
      let response;
      let ext = "mp4";
      if (!mux && !hls) {
        response = await fetch(url, { signal: controller.signal, credentials: "omit" });
        if (response.status !== 200 || !response.body || !media.mediaUrl(response.url, job.platform || media.defaultPlatform)) {
          return { error: "SERVER_BAD_CONTENT" };
        }
        const mime = response.headers.get("content-type") || "";
        if (/^(?:text\/|application\/(?:json|(?:xhtml\+)?xml|vnd\.apple\.mpegurl|dash\+xml))/i.test(mime)) {
          return { error: "SERVER_BAD_CONTENT" };
        }
        if (job.platform === "web") {
          ext = media.webVideoFormat(response.url, mime);
          if (!ext && job.webFormat === "video" && /^(?:application\/octet-stream\s*(?:;|$)|$)/i.test(mime)) {
            ext = await formatFromHeader(response);
          }
          if (!ext || ext === "hls") return { error: "SERVER_BAD_CONTENT" };
        } else {
          ext = media.extension(job.kind, response.url || url, mime);
        }
      }
      clearTimeout(timer);
      fetching = false;
      const path = (job.stem + "." + ext).split("/");
      const name = path.pop();
      const relative = [...path, name].join("/");
      let parent = root;
      for (const item of path) parent = await parent.getDirectoryHandle(item, { create: true });
      const lockPrefix = "douyin:" + job.folderId + ":" + path.join("/").toLowerCase() + "/";
      const make = async (target, overwrite) => {
        const existing = await entry(parent, target);
        if (existing === "directory" || existing && !overwrite) return null;
        const handle = existing || await parent.getFileHandle(target, { create: true });
        return { handle, created: !existing };
      };

      const store = async (target, overwrite) => {
        const targetFile = await make(target, overwrite);
        if (!targetFile) return null;
        const { handle, created } = targetFile;
        let writable;
        try {
          writable = await handle.createWritable({ mode: "exclusive" });
          resetTimeout(45000);
          const onWrite = size => {
            resetTimeout(45000);
            progress(size, 0);
          };
          if (hls || mux) {
            fetching = true;
            const control = { signal: controller.signal, onWrite };
            if (hls) {
              const error = await saveHls(url, writable, { ...control, quality: job.webQuality });
              if (error) throw Object.assign(new Error(error), { downloadError: error });
            } else {
              await combineBiliTracks(url, job.audioUrls[job.attempt] || job.audioUrls[0], writable, control);
            }
          } else {
            const total = Number(response.headers.get("content-length")) || 0;
            let received = 0;
            await response.body.pipeThrough(new TransformStream({
              transform(chunk, stream) {
                received += chunk.byteLength;
                resetTimeout(45000);
                progress(received, total);
                stream.enqueue(chunk);
              },
            })).pipeTo(writable, { signal: controller.signal });
          }
          return { name: [...path, target].join("/") };
        } catch (error) {
          await writable?.abort().catch(() => {});
          if (created) {
            try {
              const current = await parent.getFileHandle(target);
              if (await current.isSameEntry(handle) && !(await current.getFile()).size) await parent.removeEntry(target);
            } catch {
              // The temporary target may already have been removed.
            }
          }
          throw error;
        }
      };

      if (job.decision?.path === relative && job.decision.action === "rename") {
        const stem = name.slice(0, -(ext.length + 1));
        for (let counter = 2; counter <= 10000; counter++) {
          const candidate = `${stem} (${counter}).${ext}`;
          const result = await navigator.locks.request(lockPrefix + candidate.toLowerCase(), { ifAvailable: true },
            lock => lock ? store(candidate, false) : null);
          if (result) return result;
        }
        return { error: "FILE_NO_FREE_NAME" };
      }

      return await navigator.locks.request(lockPrefix + name.toLowerCase(), async () => {
        const current = await entry(parent, name);
        const overwrite = job.decision?.path === relative && job.decision.action === "overwrite";
        if (current && (!overwrite || current === "directory")) {
          return { conflict: { path: relative, canOverwrite: current !== "directory" } };
        }
        return await store(name, overwrite) || { conflict: { path: relative, canOverwrite: true } };
      });
    } catch (error) {
      if (error.downloadError) return { error: error.downloadError };
      if (error.name === "NotAllowedError" || error.name === "SecurityError") return { permission: true };
      if (fetching || error.name === "AbortError" || error instanceof TypeError) return { error: "NETWORK_FAILED" };
      return { error: "FILE_" + error.name };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  return { receive };
})();
