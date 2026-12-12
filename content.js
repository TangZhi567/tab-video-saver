(() => {
  "use strict";
  const media = globalThis.DouyinLocalMedia;
  const platform = media.platformForUrl(location.href);
  const config = media.platforms[platform];
  if (!config?.pageScript || globalThis.tabVideoSaverBridgeV2) return;
  globalThis.tabVideoSaverBridgeV2 = true;

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    const readParts = message?.type === "read-parts";
    if (readParts) {
      if (!config.supportsParts || !media.isWorkId(message.id, platform)) return;
    } else if (message?.type !== "read-page") return;
    const nonce = crypto.randomUUID();
    let timer;
    const finish = value => {
      clearTimeout(timer);
      window.removeEventListener(media.mediaEvent, receive);
      reply(value);
    };
    const receive = event => {
      if (typeof event.detail !== "string" || event.detail.length > 10000000) return;
      try {
        const value = JSON.parse(event.detail);
        if (value.nonce === nonce) finish(value);
      } catch {
        // Ignore unrelated or malformed page events.
      }
    };
    window.addEventListener(media.mediaEvent, receive);
    timer = setTimeout(() => finish(null), readParts ? 23000 : config.pageTimeout);
    window.dispatchEvent(new CustomEvent(media.readEvent, {
      detail: readParts ? [nonce, "parts", message.id, media.batchQuality(message.preferred)].join("|") : nonce,
    }));
    return true;
  });
})();
