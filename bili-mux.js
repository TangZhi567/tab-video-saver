import {
  EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, MP4, Mp4OutputFormat, Output, StreamTarget, UrlSource,
} from "./vendor/mediabunny-1.66.5.mjs";

export async function combineBiliTracks(videoUrl, audioUrl, writable, control) {
  const { signal, onWrite } = control;
  const media = globalThis.DouyinLocalMedia;
  const source = url => new UrlSource(url, {
    requestInit: { credentials: "omit" },
    maxCacheSize: 8 * 1024 * 1024,
    getRetryDelay: () => null,
    handleUnhandledError: () => {},
    async fetchFn(resource, options) {
      const response = await fetch(resource, options);
      if (!response.ok || !media.mediaUrl(response.url, "bilibili") || !media.isBiliTrackUrl(response.url)) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Bilibili media unavailable");
      }
      return response;
    },
  });
  const videoInput = new Input({ source: source(videoUrl), formats: [MP4] });
  const audioInput = new Input({ source: source(audioUrl), formats: [MP4] });
  const target = new StreamTarget(new WritableStream({
    async write(chunk) {
      if (signal.aborted) throw signal.reason;
      await writable.write(chunk);
      onWrite(chunk.position + chunk.data.length);
    },
  }), { chunked: true, chunkSize: 1024 * 1024 });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const dispose = () => {
    videoInput.dispose();
    audioInput.dispose();
  };
  const abort = () => {
    dispose();
    void output.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) throw signal.reason;
    const [video, audio] = await Promise.all([videoInput.getPrimaryVideoTrack(), audioInput.getPrimaryAudioTrack()]);
    const [videoCodec, audioCodec, videoConfig, audioConfig] = await Promise.all([
      video?.getCodec(), audio?.getCodec(), video?.getDecoderConfig(), audio?.getDecoderConfig(),
    ]);
    if (!videoCodec || !audioCodec || !videoConfig || !audioConfig) throw new Error("Bilibili track metadata unavailable");
    const picture = new EncodedVideoPacketSource(videoCodec);
    const sound = new EncodedAudioPacketSource(audioCodec);
    output.addVideoTrack(picture);
    output.addAudioTrack(sound);
    await output.start();

    async function copy(track, packets, decoderConfig) {
      let first = true;
      for await (const packet of new EncodedPacketSink(track).packets()) {
        if (signal.aborted) throw signal.reason;
        await packets.add(packet, first ? { decoderConfig } : undefined);
        first = false;
      }
      if (first) throw new Error("Bilibili media track is empty");
      packets.close();
    }

    await Promise.all([copy(video, picture, videoConfig), copy(audio, sound, audioConfig)]);
    await output.finalize();
    if (signal.aborted) throw signal.reason;
    await writable.close();
  } catch (error) {
    dispose();
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    dispose();
  }
}
