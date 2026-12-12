import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys


ROOT = Path(__file__).resolve().parent
OUTPUT_FIELDS = {
    "author": "%(uploader).24s",
    "title": "%(title).60s",
    "id": "%(id)s",
}


def reply(**message):
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


def read_request():
    length = sys.stdin.buffer.read(4)
    if len(length) != 4:
        return {}
    size = struct.unpack("<I", length)[0]
    if not 0 < size <= 16384:
        return {}
    value = json.loads(sys.stdin.buffer.read(size))
    return value if isinstance(value, dict) else {}


def choose_folder(name, relative):
    import tkinter as tk
    from tkinter import filedialog, messagebox

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        while True:
            selected = filedialog.askdirectory(parent=root, mustexist=True, title=f"首次打开，请选择下载目录「{name}」")
            if not selected:
                return None
            folder = Path(selected)
            if folder.name.casefold() == name.casefold() and (folder / relative).is_file():
                return folder
            messagebox.showwarning("目录不匹配", f"请选择包含「{relative}」的下载目录「{name}」。", parent=root)
    finally:
        root.destroy()


def open_folder(request):
    name = request.get("relativeName")
    if not isinstance(name, str) or not name or any(c in name for c in "\\:\0"):
        return {"error": "INVALID_REQUEST"}
    if any(part.rstrip(" .") == "" for part in name.split("/")):
        return {"error": "INVALID_REQUEST"}
    relative = Path(name)
    path = request.get("folderPath")
    if path:
        if not isinstance(path, str):
            return {"error": "INVALID_FOLDER"}
        folder = Path(path)
    else:
        label = request.get("folderName")
        if not isinstance(label, str) or not label:
            return {"error": "INVALID_FOLDER"}
        folder = choose_folder(label, relative)
        if not folder:
            return {"canceled": True}
    if not folder.is_absolute() or not (folder / relative.parent).is_dir():
        return {"error": "INVALID_FOLDER"}
    base = folder.resolve(strict=True)
    target = (folder / relative.parent).resolve(strict=True)
    if not target.is_relative_to(base):
        return {"error": "INVALID_FOLDER"}
    os.startfile(str(target), "explore")
    return {"opened": True, "folderPath": str(folder)}


def download(request, paths):
    video_id = request.get("videoId")
    if not isinstance(video_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        return "INVALID_VIDEO"

    destination = request.get("folderPath")
    if destination:
        if not isinstance(destination, str):
            return "INVALID_FOLDER"
        folder = Path(destination)
        if not folder.is_absolute() or not folder.is_dir():
            return "INVALID_FOLDER"
    else:
        folder = Path.home() / "Downloads"
        folder.mkdir(exist_ok=True)

    keys = request.get("naming")
    if not isinstance(keys, list):
        keys = []
    names = [OUTPUT_FIELDS[key] for key in keys if isinstance(key, str) and key in OUTPUT_FIELDS]
    filename = "-".join(names or [OUTPUT_FIELDS["title"]]) + ".%(ext)s"
    url = "https://www.youtube.com/watch?v=" + video_id
    command = [
        paths["ytDlp"], "--ignore-config", "--no-plugin-dirs", "--no-playlist",
        "--no-overwrites", "--windows-filenames", "--trim-filenames", "150",
        "--encoding", "utf-8", "--no-warnings", "--socket-timeout", "20",
        "--ffmpeg-location", paths["ffmpeg"], "--merge-output-format", "mp4",
        "--format", "bv[vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4]/bv[ext=mp4]+ba[ext=m4a]/b",
        "--paths", str(folder), "--output", filename,
        "--newline", "--progress", "--progress-template",
        "download:progress:%(progress.downloaded_bytes)s:%(progress.total_bytes)s",
        "--print", "after_move:file:%(filepath)s", "--", url,
    ]
    if paths.get("node"):
        command[1:1] = ["--js-runtimes", "node:" + paths["node"]]
    output = ""
    failure = "DOWNLOAD_FAILED"
    with subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace", creationflags=subprocess.CREATE_NO_WINDOW,
    ) as process:
        for line in process.stdout:
            line = line.rstrip("\r\n")
            if line.startswith("progress:"):
                progress = re.fullmatch(r"progress:(\d+):(\d+)", line)
                if progress and int(progress[2]):
                    reply(progress=min(99, 100 * int(progress[1]) // int(progress[2])))
            elif line.startswith("file:"):
                output = line[5:]
            elif "sign in" in line.lower() or "login required" in line.lower():
                failure = "SIGN_IN_REQUIRED"
            elif "video unavailable" in line.lower() or "video is unavailable" in line.lower():
                failure = "VIDEO_UNAVAILABLE"
        if process.wait() == 0 and output and Path(output).is_file():
            reply(saved=Path(output).name, folderPath=str(Path(output).absolute().parent))
            return ""
    return failure


def main():
    try:
        request = read_request()
        action = request.get("action")
        if action == "open-folder":
            reply(**open_folder(request))
            return
        if action not in ("ping", "download"):
            reply(error="INVALID_REQUEST")
            return
        paths = json.loads((ROOT / "paths.json").read_text(encoding="utf-8"))
        if not all(Path(paths[key]).is_file() for key in ("ytDlp", "ffmpeg")):
            reply(error="TOOLS_MISSING")
            return
        if action == "ping":
            reply(ready=True)
        else:
            error = download(request, paths)
            if error:
                reply(error=error)
    except (KeyError, OSError, TypeError, ValueError, ImportError):
        reply(error="HOST_FAILED")


if __name__ == "__main__":
    main()
