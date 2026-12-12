export const hostName = "com.tab_video_saver.youtube";
let port;
let state;

export async function youTubeStatus() {
  if (!state) {
    const { youtubeCompleted } = await chrome.storage.session.get("youtubeCompleted");
    state ??= youtubeCompleted || { active: 0, percent: null, completed: 0, failed: 0 };
  }
  return state;
}

export function downloadYouTube(videoId, settings) {
  if (port) return { added: 0, requested: 1 };
  const connection = chrome.runtime.connectNative(hostName);
  port = connection;
  state = { active: 1, percent: null, completed: 0, failed: 0 };
  void chrome.storage.session.remove("youtubeCompleted");

  function finish(result) {
    if (port !== connection) return;
    port = null;
    state = { active: 0, percent: null, completed: result.saved ? 1 : 0, failed: result.error ? 1 : 0,
      lastError: result.error, saved: result.saved };
    if (result.saved) {
      state.lastSaved = { name: result.saved, folderPath: result.folderPath || settings.path };
      void chrome.storage.session.set({ youtubeCompleted: state });
    }
    connection.disconnect();
  }

  connection.onMessage.addListener(message => {
    if (message.saved || message.error) finish(message);
    else if (Number.isFinite(message.progress)) state.percent = Math.max(state.percent || 0, Math.min(99, message.progress));
  });
  connection.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message || "";
    if (port === connection) {
      port = null;
      state = { active: 0, percent: null, completed: 0, failed: 1,
        lastError: /not found|forbidden/i.test(reason) ? "HOST_NOT_READY" : "HOST_FAILED" };
    }
  });
  try {
    connection.postMessage({ action: "download", videoId, folderPath: settings.path, naming: settings.naming });
  } catch {
    finish({ error: "HOST_FAILED" });
  }
  return { added: 1, requested: 1 };
}
