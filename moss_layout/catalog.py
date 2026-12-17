"""Shared LoRA names and read-only model-family hints for the frontend."""

import asyncio
import json
import re
import struct
import sys
from functools import lru_cache
from pathlib import Path

from .lora import TURBO


def family(text):
    text = text.lower()
    if re.search(r"\banima\b|waianima|anima[_-]", text):
        return "Anima"
    if any(s in text for s in ("moss", "oneobsession", "miaomiao")):
        return "MOSS"
    if "sdxl" in text or "stable-diffusion-xl" in text:
        return "SDXL"
    if "flux" in text:
        return "Flux"
    return ""


@lru_cache(maxsize=4096)
def classify(path, modified):
    # mtime invalidates cached hints on replacement. Never deserialize weights.
    if path.suffix.lower() != ".safetensors":
        return ""
    try:
        with path.open("rb") as stream:
            size, = struct.unpack("<Q", stream.read(8))
            if not 0 < size <= 8 * 1024 * 1024:
                return ""
            header = json.loads(stream.read(size))
        meta = header.get("__metadata__") or {}
        for key in ("ss_base_model_version", "modelspec.architecture", "ss_sd_model_name"):
            match = family(str(meta.get(key, "")))
            if match:
                return match
        for key in header:
            if "layers_0_proj_ffn_down" in key or "layers.0.proj.ffn_down" in key:
                return "MOSS"
    except (OSError, ValueError, TypeError, AttributeError, struct.error):
        pass
    return ""


def inventory(paths):
    rows = []
    for name in paths.get_filename_list("loras"):
        filename = name.replace("\\", "/").split("/")[-1]
        turbo = filename in TURBO
        hint = "MOSS" if turbo else family(name)
        if not hint:
            location = paths.get_full_path("loras", name)
            if location:
                path = Path(location)
                try:
                    hint = classify(path, path.stat().st_mtime_ns)
                except OSError:
                    continue
        rows.append({"file": name, "family": hint, "turbo": turbo})
    return rows


def read_aliases(path):
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("备注文件格式错误")
    return data


def save_alias(path, files, name, alias):
    if not isinstance(name, str) or name not in files:
        raise ValueError("请先刷新并选择存在的 LoRA 文件")
    if not isinstance(alias, str) or len(alias.strip()) > 120 or any(c in alias for c in "\r\n\0"):
        raise ValueError("备注应为单行文字，最多 120 字")
    entries = read_aliases(path)
    if alias.strip():
        entries[name] = alias.strip()
    else:
        entries.pop(name, None)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(entries, ensure_ascii=False, indent=4), encoding="utf-8")
    temp.replace(path)
    return entries


def register_catalog():
    # Local tests and offline workflow generation do not run a ComfyUI server.
    server = sys.modules.get("server")
    instance = getattr(getattr(server, "PromptServer", None), "instance", None)
    if instance is None:
        return

    from aiohttp import web
    import folder_paths

    folder = Path(folder_paths.get_system_user_directory("moss_layout"))
    path = folder / "lora-names.json"
    lock = asyncio.Lock()

    @instance.routes.get("/moss_layout/loras")
    async def list_files(request):
        files = await asyncio.to_thread(inventory, folder_paths)
        return web.json_response({"files": files, "aliases": read_aliases(path)},
                                 headers={"Cache-Control": "no-store"})

    @instance.routes.post("/moss_layout/alias")
    async def update_alias(request):
        if request.content_type != "application/json":
            raise web.HTTPUnsupportedMediaType()
        try:
            body = await request.json()
            if not isinstance(body, dict):
                raise ValueError("需要文件路径和备注名")
            async with lock:
                entries = await asyncio.to_thread(save_alias, path, folder_paths.get_filename_list("loras"),
                                                  body.get("file"), body.get("alias"))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        return web.json_response({"aliases": entries})
