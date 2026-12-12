(() => {
  const media = globalThis.DouyinLocalMedia;
  const videoSources = video => video.currentSrc
    ? [[video.currentSrc, ""]]
    : [[video.src, ""], ...[...video.querySelectorAll("source[src]")].map(source => [source.src, source.type])];

  function report(videos) {
    const candidates = [...videos].slice(0, 40).flatMap(video => {
      if (video.mediaKeys) return [];
      const resolution = media.streamResolution(video.videoWidth, video.videoHeight);
      const title = video.title || video.getAttribute("aria-label") || "";
      return videoSources(video).slice(0, 8).flatMap(([value, mime]) => {
        const url = media.webUrl(value);
        const format = media.webVideoFormat(url, mime, resolution > 0);
        return format ? [{ url, mime, title: title.slice(0, 150), resolution }] : [];
      });
    });
    if (candidates.length) return chrome.runtime.sendMessage({ type: "web-video-sources", candidates }).catch(() => {});
  }

  function onVideo(event) {
    if (event.target instanceof HTMLVideoElement) report([event.target]);
  }

  document.addEventListener("loadedmetadata", onVideo, true);
  document.addEventListener("play", onVideo, true);
  document.addEventListener("DOMContentLoaded", () => report(document.querySelectorAll("video")), { once: true });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "scan-web-video") return;
    Promise.resolve(report(document.querySelectorAll("video"))).then(() => reply(true));
    return true;
  });
})();
