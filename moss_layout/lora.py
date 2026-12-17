"""Ordered model-only LoRAs, shared by the regular and Turbo branches."""

import json
import math

# Only v4 API prompts use these field names. New nodes use variable-length lists.
SLOTS = ("style_1", "style_2", "control_1", "control_2")
NONE = "None"
TURBO = {"base_8step_turbo_lora_v1b.safetensors", "moss_sft_turbo_v1_comfy_fused_qkv.safetensors"}


def available(files):
    # Leave third-party folders available, filtering only known incompatible files.
    return [NONE] + [path for path in files if path.replace("\\", "/").split("/")[-1] not in TURBO
                     and "anima" not in path.replace("\\", "/").lower().split("/")]


def active_slots(settings):
    seen = set()
    for slot in SLOTS:
        name = settings[slot]
        strength = settings[f"{slot}_weight"]
        if not settings[f"{slot}_on"] or name == NONE or not strength:
            continue
        if name in seen:
            raise ValueError(f"{slot} 重复启用了同一个 LoRA，请合并权重或关闭一项")
        seen.add(name)
        trigger = settings[f"{slot}_trigger"].strip()
        if trigger.lower() == "auto":
            trigger = "miao_skin" if name.endswith("Tianliang-v3.safetensors") else ""
        yield name, strength, trigger


def legacy_stack(values):
    """Convert a v4 workflow without losing weights, triggers or disabled files."""
    groups = {"style": [], "control": []}
    for index, slot in enumerate(SLOTS):
        enabled, name, weight, trigger = values[4 * index:4 * index + 4]
        if name and name != NONE:
            groups[slot.split("_")[0]].append({
                "file": name, "enabled": enabled, "weight": weight, "trigger": trigger
            })
    return groups


def active_rows(raw, filenames):
    data = json.loads(raw)
    if not isinstance(data, dict) or not all(isinstance(data.get(k), list) for k in ("style", "control")):
        raise ValueError("LoRA 配置需要 style 和 control 两个数组")
    seen = set()
    for group, label in (("style", "风格"), ("control", "控制")):
        for index, row in enumerate(data[group], 1):
            where = f"{label} {index}"
            if not isinstance(row, dict) or type(row.get("enabled")) is not bool:
                raise ValueError(f"{where} 需要布尔开关 enabled")
            if not row["enabled"]:
                continue
            strength = row.get("weight", 1)
            if type(strength) not in (int, float) or not math.isfinite(strength) or not -10 <= strength <= 10:
                raise ValueError(f"{where} 权重应在 -10 到 10 之间")
            if not strength:
                continue
            name = row.get("file")
            if not isinstance(name, str) or name not in filenames:
                raise ValueError(f"{where} 文件不在本机 LoRA 列表中，请刷新并重新选择")
            if name in seen:
                raise ValueError(f"{where} 重复启用了 {name}，请关闭其中一项")
            seen.add(name)
            trigger = row.get("trigger", "auto")
            if not isinstance(trigger, str):
                raise ValueError(f"{where} 触发词必须是文本")
            trigger = trigger.strip()
            if trigger.lower() == "auto":
                trigger = "miao_skin" if name.endswith("Tianliang-v3.safetensors") else ""
            yield name, strength, trigger


def load_entries(model, entries):
    from nodes import LoraLoaderModelOnly

    triggers = []
    for name, strength, trigger in entries:
        model, = LoraLoaderModelOnly().load_lora_model_only(model, name, strength)
        if trigger and trigger not in triggers:
            triggers.append(trigger)
    return model, ", ".join(triggers)


class FlexibleLoraStack:
    CATEGORY = "loaders"
    DESCRIPTION = "按风格、控制的顺序加载任意数量的模型侧 LoRA。文件按相对路径识别，备注名不参与执行。"
    RETURN_TYPES = ("MODEL", "STRING")
    RETURN_NAMES = ("model", "triggers")
    FUNCTION = "apply"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL",),
            "stack_json": ("STRING", {
                "default": '{"style":[],"control":[]}', "multiline": True, "dynamicPrompts": False
            }),
        }}

    def apply(self, model, stack_json):
        import folder_paths

        # Validate the entire request before loading any weights from disk.
        entries = list(active_rows(stack_json, set(folder_paths.get_filename_list("loras"))))
        return load_entries(model, entries)


class MossLoraStack:
    DEPRECATED = True
    CATEGORY = "model/conditioning/moss_image"
    DESCRIPTION = "按顺序加载两个风格和两个控制 LoRA，仅作用于模型。auto 自动补入已知触发词，留空可禁用。Turbo 在单独分支启用。"
    RETURN_TYPES = ("MODEL", "STRING")
    RETURN_NAMES = ("model", "triggers")
    FUNCTION = "apply"

    @classmethod
    def INPUT_TYPES(cls):
        import folder_paths

        choices = available(folder_paths.get_filename_list("loras"))
        fields = {"model": ("MODEL",)}
        for slot in SLOTS:
            fields[f"{slot}_on"] = ("BOOLEAN", {"default": False})
            fields[slot] = (choices, {"default": NONE})
            fields[f"{slot}_weight"] = ("FLOAT", {"min": -10.0, "max": 10.0, "step": 0.05, "default": 1.0})
            fields[f"{slot}_trigger"] = ("STRING", {"default": "auto", "dynamicPrompts": False})
        return {"required": fields}

    def apply(self, model, **settings):
        return load_entries(model, active_slots(settings))
