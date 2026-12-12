(() => {
  "use strict";
  // This bridge runs in the isolated world. Only the page parser loads media.js.
  if (globalThis.tabVideoSaverBridgeV2) return;
  globalThis.tabVideoSaverBridgeV2 = true;

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "read-media" || message.origin !== location.origin) return;
    const { readEvent, mediaEvent, timeout, args } = message;
    const nonce = crypto.randomUUID();
    let timer;
    const finish = value => {
      clearTimeout(timer);
      window.removeEventListener(mediaEvent, receive);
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
    window.addEventListener(mediaEvent, receive);
    timer = setTimeout(() => finish(null), timeout);
    window.dispatchEvent(new CustomEvent(readEvent, {
      detail: [nonce, ...args].join("|"),
    }));
    return true;
  });
})();
