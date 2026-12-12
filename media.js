globalThis.DouyinLocalMedia = (() => {
  "use strict";

  const defaultPlatform = "douyin";
  const douyinSite = "https://www.douyin.com";
  const playPath = /^\/aweme\/v1\/(?:web\/)?play\/?$/;
  const idPattern = /^\d{10,25}$/;
  const isId = value => typeof value === "string" && idPattern.test(value);
  const isBiliId = value => typeof value === "string" && /^(?:BV[A-Za-z0-9]{10}|av\d{1,20})(?:-P[1-9]\d{0,4})?$/i.test(value);
  const isYouTubeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{11}$/.test(value);
  const readEvent = "tab-video-saver:read:v2";
  const mediaEvent = "tab-video-saver:media:v2";
  const biliHosts = ["bilivideo.com", "bilivideo.cn", "acgvideo.com"];
  const platforms = {
    douyin: {
      name: "抖音",
      site: douyinSite,
      mediaHosts: [
        "douyinvod.com", "douyinpic.com", "douyincdn.com", "douyinstatic.com",
        "byteimg.com", "ibytedtos.com", "bytecdn.cn", "pstatp.com",
        "amemv.com", "snssdk.com", "bytefcdnrd.com", "zjcdn.com", "zijieapi.com",
      ],
      siteMediaPath: playPath,
      pageScript: "page.js",
      isWorkId: isId,
      exampleWorkId: "7391111111111111111",
      pageTimeout: 1400,
      audioLabel: "保存原声",
    },
    bilibili: {
      name: "哔哩哔哩",
      site: "https://www.bilibili.com",
      pageScript: "bili-page.js",
      mediaHosts: [...biliHosts, "hdslb.com"],
      upgradeHttp: true,
      isWorkId: isBiliId,
      exampleWorkId: "BV1ab411c7de",
      pageTimeout: 11500,
      waitForVideo: true,
      audioLabel: "保存音频",
      supportsParts: true,
    },
    youtube: {
      name: "YouTube",
      site: "https://www.youtube.com",
      siteAliases: ["https://youtube.com", "https://m.youtube.com"],
      isWorkId: isYouTubeId,
      exampleWorkId: "aqz-KE-bpKQ",
    },
    web: {
      name: "通用网页",
      isWorkId: () => false,
      exampleWorkId: "",
    },
  };
  const platformId = value => typeof value === "string" && Object.hasOwn(platforms, value) ? value : defaultPlatform;
  const webStoragePrefix = "web-videos:";
  const webStorageKey = tabId => webStoragePrefix + tabId;
  const hostMatches = (host, domains) => domains.some(domain => host === domain || host.endsWith("." + domain));
  const isWorkId = (value, platform = defaultPlatform) => Object.hasOwn(platforms, platform) && platforms[platform].isWorkId(value);
  function platformForUrl(value) {
    try {
      const { origin, protocol, username, password } = new URL(value);
      if (!["http:", "https:"].includes(protocol) || username || password) return "";
      return Object.keys(platforms).find(key => {
        const { site, siteAliases } = platforms[key];
        return site === origin || siteAliases?.includes(origin);
      }) || "web";
    } catch {
      return "";
    }
  }

  function youTubeId(value) {
    if (platformForUrl(value) !== "youtube") return "";
    const url = new URL(value);
    const id = url.pathname === "/watch" ? url.searchParams.get("v") :
      /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1];
    return isYouTubeId(id) ? id : "";
  }

  function webUrl(value) {
    if (typeof value !== "string" || value.length > 6000 || !/^https?:\/\//i.test(value)) return "";
    try {
      const url = new URL(value);
      if (url.username || url.password) return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  const videoMime = {
    "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-m4v": "m4v",
    "video/x-matroska": "mkv", "video/x-msvideo": "avi", "video/mpeg": "mpg", "video/ogg": "ogv", "video/3gpp": "3gp",
  };
  const hlsMime = /^(?:application|audio)\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)$/;

  function webVideoFormat(url, mime = "", fromPlayer = false) {
    const source = webUrl(url);
    if (!source) return "";
    const { pathname, searchParams } = new URL(source);
    if (/\/dash\/|\.(?:mpd|m4s|cmf[av]|ts|m4a|aac)(?:$|\/)/i.test(pathname) ||
        /(?:^|\/)(?:init|seg(?:ment)?|chunk)[-_.]?\d*\.mp4$/i.test(pathname) ||
        [...searchParams.keys()].some(key => /^(?:range|bytestart|byteend)$/i.test(key))) return "";
    const type = mime.split(";", 1)[0].trim().toLowerCase();
    if (hlsMime.test(type) || (!type || type === "application/octet-stream") && /\.m3u8?$/i.test(pathname)) return "hls";
    if (Object.hasOwn(videoMime, type)) return videoMime[type];
    if (type && type !== "application/octet-stream") return "";
    return /\.(mp4|webm|mov|m4v|mkv|avi|mpg|mpeg|ogv|3gp)$/i.exec(pathname)?.[1].toLowerCase() ||
      (fromPlayer ? "video" : "");
  }
  const list = value => Array.isArray(value) ? value : [];
  const clean = (value, max) => typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max)
    : "";

  function route(value) {
    let url;
    try {
      url = new URL(value, douyinSite);
    } catch {
      return { id: "", profile: "", feed: false };
    }
    const modal = url.searchParams.get("modal_id");
    const path = /^\/(?:video|note|slides)\/(\d{10,25})(?:\/|$)/.exec(url.pathname);
    const profile = /^\/user\/([\w-]+)\/?$/.exec(url.pathname);
    return {
      id: isId(modal) ? modal : path?.[1] || "",
      profile: profile?.[1] || "",
      feed: /^\/(?:$|jingxuan(?:\/|$)|recommend(?:\/|$)|follow(?:\/|$)|channel(?:\/|$)|hot(?:\/|$))/.test(url.pathname),
    };
  }

  function mediaUrl(value, platform = defaultPlatform) {
    if (platform === "web") return webUrl(value);
    if (!platforms[platform]?.mediaHosts || typeof value !== "string" ||
        value.length > 6000 || !/^(?:https?:)?\/\//i.test(value)) return "";
    const config = platforms[platform];
    try {
      const url = new URL(value, config.site);
      if (url.port || url.username || url.password) return "";
      const allowed = hostMatches(url.hostname, config.mediaHosts) ||
        (url.origin === config.site && config.siteMediaPath?.test(url.pathname));
      if (!allowed) return "";
      if (config.upgradeHttp && url.protocol === "http:") url.protocol = "https:";
      if (url.protocol !== "https:") return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  function urls(...values) {
    const found = new Set();
    const add = (value, depth) => {
      if (typeof value === "string") {
        const url = mediaUrl(value);
        if (url) found.add(url);
      } else if (value && depth > 0) {
        const candidates = Array.isArray(value) ? value : [
          value.urlList, value.url_list, value.src, value.url, value.mainUrl,
          value.main_url, value.backupUrl, value.backup_url,
        ];
        for (const candidate of candidates.slice(0, 24)) add(candidate, depth - 1);
      }
    };
    for (const value of values) add(value, 4);
    return [...found];
  }

  const formatText = url => {
    const parsed = new URL(url);
    return [parsed.pathname, parsed.searchParams.get("mime_type"), parsed.searchParams.get("format"),
      parsed.searchParams.get("video_id")].filter(Boolean).join(" ").toLowerCase();
  };
  const isSegment = url => /(?:\b(?:m3u8|mpd|m4s)(?:\b|_)|\/dash\/)/.test(formatText(url)) ||
    /(?:\?|&)(?:range|bytestart|byteend)=/i.test(url);
  const isBiliTrackUrl = url => hostMatches(new URL(url).hostname, biliHosts) &&
    !/(?:\?|&)(?:range|bytestart|byteend)=/i.test(url) && !/\.(?:m3u8|mpd)(?:[?#]|$)/i.test(url);
  const isAudioUrl = url => /(?:[._\/](?:mp3|m4a|aac|opus)\b|\baudio_)/.test(formatText(url));
  const isMarked = url => /\/playwm\/|\/mps\/logo\/|[?&](?:watermark|logo_name)=(?!0(?:&|$))/i.test(url);
  const direct = url => !playPath.test(new URL(url).pathname);
  const order = (a, b) => Number(isMarked(a)) - Number(isMarked(b)) || Number(direct(b)) - Number(direct(a));

  function streamResolution(width, height) {
    const sides = [Number(width), Number(height)];
    return sides.every(side => Number.isInteger(side) && side > 0 && side <= 16384) ? Math.min(...sides) : 0;
  }

  function streamFps(value) {
    const match = /^(\d+(?:\.\d+)?)(?:\/(\d+))?$/.exec(String(value ?? "").trim());
    const fps = match ? Number(match[1]) / Number(match[2] ?? 1) : 0;
    return fps >= 1 && fps <= 240 ? Math.round(fps) : 0;
  }

  function qualityLabel(resolution, fps) {
    const names = { 1440: "2K (1440p)", 2160: "4K (2160p)", 4320: "8K (4320p)" };
    const label = resolution ? names[resolution] || resolution + "p" : "网页画质";
    return fps ? label + " " + fps + "帧" : label;
  }

  function qualityVariants(variants) {
    const known = new Map();
    const ambiguous = new Set();
    for (const variant of variants) {
      for (const url of variant.urls) {
        const previous = known.get(url);
        if (previous && (variant.resolution && previous.resolution && variant.resolution !== previous.resolution ||
            variant.fps && previous.fps && variant.fps !== previous.fps)) ambiguous.add(url);
        known.set(url, { resolution: variant.resolution || previous?.resolution, fps: variant.fps || previous?.fps });
      }
    }
    const qualities = new Set();
    const seenUrls = new Set();
    const options = [...variants].sort((a, b) =>
      b.resolution - a.resolution || b.fps - a.fps ||
      order(a.urls[0], b.urls[0]) || Number(a.codec) - Number(b.codec) || b.bitrate - a.bitrate
    ).flatMap(variant => {
      const label = qualityLabel(variant.resolution, variant.fps);
      const urls = variant.urls.filter(url => !seenUrls.has(url) && !ambiguous.has(url));
      if (!urls.length || qualities.has(label)) return [];
      qualities.add(label);
      urls.forEach(url => seenUrls.add(url));
      return [{ label, urls, resolution: variant.resolution, fps: variant.fps, audioUrls: variant.audioUrls }];
    });
    if (!options.length && variants.length) {
      const { urls, audioUrls } = variants[0];
      return [{ label: qualityLabel(0, 0), urls, resolution: 0, fps: 0, audioUrls }];
    }
    return options;
  }

  const batchQualities = ["best", "2160", "1440", "1080", "1080:60", "1080:30", "720", "720:60", "720:30", "480", "360"];
  const batchQuality = value => batchQualities.includes(value) ? value : "best";

  function batchVariant(variants, preferred) {
    if (batchQuality(preferred) === "best") return variants[0];
    const [resolution, fps] = preferred.split(":").map(Number);
    return variants.find(item => item.resolution > 0 && item.resolution <= resolution &&
      (!fps || item.fps > 0 && item.fps <= fps));
  }

  function batchWork(work, preferred) {
    if (!work.variants.length) return work;
    const variant = batchVariant(work.variants, preferred);
    return variant ? { ...work, variants: [variant] } : null;
  }

  function videoOptions(video) {
    if (!video || typeof video !== "object") return [];
    const variants = [];
    const add = (source, base, hevc = false) => {
      if (!source || typeof source !== "object") return;
      const address = source.playAddr ?? source.play_addr;
      let candidates = urls(address, source.playApi, base ? source.urlList ?? source.url_list : undefined)
        .filter(url => !isSegment(url) && !isAudioUrl(url)).sort(order).slice(0, 5);
      if (!candidates.length) return;
      const streamUrls = candidates.filter(direct);
      if (streamUrls.length) candidates = streamUrls;
      const gear = clean(source.gearName ?? source.gear_name, 100);
      const resolution = streamUrls.length && (streamResolution(address?.width, address?.height) ||
        (!base ? streamResolution(source.width, source.height) : 0)) || 0;
      const fps = streamUrls.length ? streamFps(address?.fps ?? address?.FPS ??
        (!base ? source.fps ?? source.FPS ?? source.frameRate ?? source.frame_rate : 0)) : 0;
      const codec = hevc || Number(source.isH265 ?? source.is_h265) === 1 ||
        /h26[56]|hevc|av1|bytevc/i.test([source.codec, source.videoFormat, source.video_format, gear].join(" "));
      const bitrate = Number(source.bitRate ?? source.bit_rate ?? source.bitrate) || 0;
      variants.push({ resolution, fps, bitrate, codec, urls: candidates });
    };
    for (const source of list(video.bitRateList ?? video.bit_rate ?? video.bitRate).slice(0, 30)) add(source, false);
    if (!variants.length) {
      add(video, true);
      if (!variants.length && (video.playApiH265 || video.playAddrH265 || video.play_addr_h265)) {
        add({ playApi: video.playApiH265, playAddr: video.playAddrH265 ?? video.play_addr_h265 }, true, true);
      }
    }
    return qualityVariants(variants);
  }

  function readWork(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const id = [value.awemeId, value.aweme_id, value.itemId, value.item_id, value.groupId, value.id].find(isId);
    if (!id) return null;
    const video = value.video || value.videoInfo;
    const images = [value.images, value.imagePost?.images, value.image_post?.images, value.imageInfos, value.image_infos, value.imageList]
      .find(array => Array.isArray(array) && array.length);
    if (!video && !images) return null;
    const album = list(images).slice(0, 120).map((image, index) => {
      const still = urls(image?.displayImage, image?.display_image, image?.imageUrl, image?.image_url,
        image?.originImage, image?.origin_image, image?.urlList, image?.url_list, image?.url, image?.downloadUrlList, image?.download_url_list, image);
      const motion = videoOptions(image?.video ?? image?.videoInfo ?? image?.video_info)[0]?.urls || [];
      return { number: index + 1, still: still.slice(0, 5), motion };
    }).filter(image => image.still.length || image.motion.length);
    const variants = images ? [] : videoOptions(video);
    const cover = urls(video?.originCover, video?.origin_cover, video?.originCoverUrlList, video?.origin_cover_url_list,
      video?.cover, video?.coverUrl, video?.cover_url, value?.cover, value?.coverUrl).slice(0, 5);
    const music = value.music ?? value.musicInfo ?? value.music_info;
    const audio = urls(music?.playUrl, music?.play_url, music?.playAddr, music?.play_addr, music?.url,
      ...(images ? urls(video?.playAddr, video?.play_addr, video?.playApi).filter(isAudioUrl) : [])).filter(url => !isSegment(url)).slice(0, 5);
    const author = value.author ?? value.authorInfo ?? value.author_info ?? {};
    if (!album.length && !variants.length && !cover.length && !audio.length) return null;
    return {
      id,
      title: clean(value.desc || value.description || value.title || value.caption, 150) || "抖音作品",
      author: clean(author.nickname || author.nickName || author.name, 60),
      authorId: clean(author.secUid || author.sec_uid || value.secUid || value.sec_uid, 160),
      cover, variants, album, audio,
    };
  }

  function fileStem(value, max = 55, fallback = "抖音作品") {
    const stem = clean(value, 200).replace(/[<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ").replace(/^[. ]+/, "");
    const trimmed = Array.from(stem).slice(0, max).join("").replace(/[. ]+$/, "");
    if (/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(trimmed)) return "_" + trimmed;
    return trimmed || fallback;
  }

  function primary(work, quality = 0) {
    if (work.variants.length) {
      const variant = work.variants[quality] || work.variants[0];
      return [{ kind: "video", number: 0, urls: variant.urls, audioUrls: variant.audioUrls }];
    }
    return work.album.flatMap(image => [
      { kind: "image", number: image.number, urls: image.still },
      { kind: "motion", number: image.number, urls: image.motion },
    ]).filter(file => file.urls.length);
  }

  const namingFields = { author: "作者", title: "标题", id: "作品 ID" };
  const defaultNaming = ["author", "title"];
  const oldNaming = {
    "title-id": ["title", "id"],
    title: ["title"],
    "author-title": ["author", "title"],
    id: ["id"],
  };

  function normalizeNaming(value) {
    if (Array.isArray(value)) {
      const fields = [...new Set(value.filter(field => typeof field === "string" && Object.hasOwn(namingFields, field)))];
      if (fields.length) return fields;
    }
    return [...(typeof value === "string" && Object.hasOwn(oldNaming, value) ? oldNaming[value] : defaultNaming)];
  }

  function filename(work, kind, number, format) {
    const parts = {
      author: work.author ? fileStem(work.author, 24) : "",
      title: fileStem(work.title, 44, work.platform === "web" ? "网页视频" : "抖音作品"),
      id: isWorkId(work.id, work.platform) ? work.id : "",
    };
    const name = normalizeNaming(format).map(field => parts[field]).filter(Boolean).join("-") || parts.title;
    const group = work.partGroup;
    const prefix = platforms[work.platform]?.supportsParts && isWorkId(group?.id, work.platform)
      ? `分P-${fileStem(group.title, 28)}-${group.id}/` : "";
    const index = String(number).padStart(2, "0");
    const names = { image: `图片-${index}`, motion: `实况-${index}`, cover: name + "-封面", audio: name + "-原声", video: name };
    return prefix + (kind === "image" || kind === "motion" ? name + "/" : "") + names[kind];
  }

  function extension(kind, url, mime = "") {
    const mimeTypes = {
      "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif",
      "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg", "audio/wav": "wav",
      "video/mp4": kind === "audio" ? "m4a" : "mp4", "video/webm": "webm", "video/quicktime": "mov",
    };
    const type = mime.toLowerCase().split(";")[0].trim();
    if (Object.hasOwn(mimeTypes, type)) return mimeTypes[type];
    const formats = {
      video: /(?:[._\/]|\b)(mp4|webm|mov)\b/, motion: /(?:[._\/]|\b)(mp4|webm|mov)\b/,
      audio: /(?:[._\/]|\b)(mp3|m4a|aac|ogg|opus|wav)\b/, image: /(?:[._\/]|\b)(jpe?g|png|webp|avif|gif)\b/,
      cover: /(?:[._\/]|\b)(jpe?g|png|webp|avif|gif)\b/,
    };
    const match = formats[kind].exec(formatText(url))?.[1];
    return match === "jpeg" ? "jpg" : match || ({
      image: "webp", cover: "webp", audio: isBiliTrackUrl(url) ? "m4a" : "mp3",
    }[kind] || "mp4");
  }

  return { defaultPlatform, platforms, platformId, platformForUrl, youTubeId, readEvent, mediaEvent,
    webUrl, webVideoFormat, webStorageKey, webStoragePrefix,
    biliHosts, isId, isBiliId, isWorkId, route, mediaUrl, urls,
    isSegment, isBiliTrackUrl, isAudioUrl, readWork, primary, filename, extension, namingFields, normalizeNaming,
    streamResolution, streamFps, qualityLabel,
    qualityVariants, batchQualities, batchQuality, batchWork };
})();
