"""Convert editable pixel boxes and model-facing MOSS prompts to one canonical prompt."""

import json
import math


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_text(value, location):
    require(isinstance(value, str) and value.strip(), f"{location} 不能为空")


def check_fields(obj, allowed, location):
    require(isinstance(obj, dict), f"{location} 必须是 JSON 对象")
    unknown = set(obj).difference(allowed)
    require(not unknown, f"{location} 未知字段 {', '.join(sorted(unknown))}")
    check_text(obj.get("caption"), f"{location}.caption")
    for key in ("tags", "palette", "meta"):
        if key in obj:
            require(isinstance(obj[key], list), f"{location}.{key} 必须是字符串数组")
            for entry in obj[key]:
                check_text(entry, f"{location}.{key}")


def dimensions(width, height):
    require(all(type(v) is int and 0 < v <= 16384 and v % 16 == 0 for v in (width, height)),
            "宽高应为 16 的正整数倍，最大 16384")


def convert_box(box, source, target, centered, location):
    require(isinstance(box, list) and len(box) == 4 and all(
        type(v) in (float, int) and math.isfinite(v) for v in box
    ), f"{location}.bbox 必须包含四个有限数值")
    sw, sh = source
    w, h = target
    if centered:
        top, left, bottom, right = box
        x, y, x2, y2 = left + sw / 2, top + sh / 2, right + sw / 2, bottom + sh / 2
    else:
        x, y, x2, y2 = box
    require(0 <= x < x2 <= sw and 0 <= y < y2 <= sh,
            f"{location}.bbox 越界或宽高非正，请核对坐标格式和原画布 {sw}×{sh}")
    # Enclose fractional edges before converting to centre-relative YXYX.
    result = [
        math.floor(round(y * h / sh, 9)) - h // 2,
        math.floor(round(x * w / sw, 9)) - w // 2,
        math.ceil(round(y2 * h / sh, 9)) - h // 2,
        math.ceil(round(x2 * w / sw, 9)) - w // 2,
    ]
    require(result[0] < result[2] and result[1] < result[3], f"{location}.bbox 太小")
    return result


def compile_layout(raw, width, height, triggers=""):
    dimensions(width, height)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError(f"布局 JSON 第 {exc.lineno} 行第 {exc.colno} 列有误，{exc.msg}") from exc
    require(isinstance(data, dict), "请输入 MOSS 布局 JSON 对象")
    mode = data.get("bbox_coord_space"), data.get("bbox_format")
    centered = mode == ("abs_centralized", "yxyx")
    require(centered or mode == ("abs", "xyxy"),
            "坐标格式应为 abs + xyxy（草稿）或 abs_centralized + yxyx（模型）")
    source = (width, height) if centered else (data.get("width"), data.get("height"))
    dimensions(*source)
    if centered:
        require((data.get("width", width), data.get("height", height)) == source,
                "模型 JSON 的尺寸与节点不一致，请先设置正确的宽高")
    summary = data.get("summary")
    check_fields(summary, {"caption", "meta", "canvas", "palette"}, "summary")
    if triggers.strip():
        summary["caption"] = f"{triggers.strip()}, {summary['caption']}"
    require(summary.get("canvas", "single") in ("single", "multi_panel", "collage"),
            "summary.canvas 只支持 single、multi_panel、collage")
    items = data.get("items")
    require(isinstance(items, list), "items 必须是数组")
    if not items:
        return summary["caption"]
    for index, item in enumerate(items, 1):
        where = f"元素 {index}"
        # Keep the editable name separate in drafts, merge it for the model.
        require(isinstance(item, dict), f"{where} 必须是 JSON 对象")
        name = item.pop("name", "")
        require(isinstance(name, str), f"{where}.name 必须是字符串")
        if name.strip():
            detail = item.get("caption", "")
            require(isinstance(detail, str), f"{where}.caption 必须是字符串")
            item["caption"] = ", ".join(s.strip() for s in (name, detail) if s.strip())
        check_fields(item, {"label", "caption", "text", "tags", "palette", "bbox"}, where)
        require(item.get("label") in ("character", "object", "text"), f"{where} 类型应为 character、object 或 text")
        if item["label"] == "text" or "text" in item:
            check_text(item.get("text"), f"{where}.text")
        item["bbox"] = convert_box(item.get("bbox"), source, (width, height), centered, where)
    payload = dict(summary=summary, items=items, bbox_coord_space="abs_centralized", bbox_format="yxyx")
    return json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
