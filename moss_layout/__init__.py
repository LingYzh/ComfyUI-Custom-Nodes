import json

from .layout import compile_layout
from .lora import FlexibleLoraStack, MossLoraStack
from .catalog import register_catalog

EXAMPLE = {
    "width": 1024, "height": 1024, "bbox_coord_space": "abs", "bbox_format": "xyxy",
    "summary": {"caption": "A Japanese summer festival at twilight, anime illustration, rich indigo sky, golden reflections on the sea."},
    "items": [
        {"label": "character", "name": "Taihou from AzurLane", "caption": "adult woman with long dark hair, red eyes and an ornate black silk kimono embroidered with gold phoenixes, holding a folding fan.", "bbox": [48, 96, 616, 1024]},
        {"label": "object", "name": "Red paper lantern", "caption": "A large glowing Japanese lantern with a gold tassel.", "bbox": [680, 32, 976, 432]},
    ],
}


class MossLayoutStudio:
    CATEGORY = "model/conditioning/moss_image"
    DESCRIPTION = "画面布局转 MOSS 正向提示词。宽高连接 EmptyFlux2LatentImage。草稿随宽高缩放，模型 JSON 使用当前画布尺寸。"
    FUNCTION = "encode"
    RETURN_TYPES = ("STRING", "INT", "INT")
    RETURN_NAMES = ("prompt", "width", "height")

    @classmethod
    def INPUT_TYPES(cls):
        size = {"default": 1024, "min": 16, "max": 16384, "step": 16}
        return {"required": {
            "width": ("INT", dict(size)),
            "height": ("INT", dict(size)),
            "layout_json": ("STRING", {
                "default": json.dumps(EXAMPLE, ensure_ascii=False, indent=2),
                "multiline": True,
                "dynamicPrompts": False,
                "tooltip": "支持左上角像素草稿 abs / xyxy 和官方中心坐标 abs_centralized / yxyx。"
            }),
        }, "optional": {"triggers": ("STRING", {"forceInput": True})}}

    def encode(self, width, height, layout_json, triggers=""):
        return compile_layout(layout_json, width, height, triggers), width, height


NODE_CLASS_MAPPINGS = {
    "MossLayoutStudio": MossLayoutStudio,
    "MossLoraStack": MossLoraStack,
    "FlexibleLoraStack": FlexibleLoraStack,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "MossLayoutStudio": "MOSS Layout Studio · 画面布局",
    "MossLoraStack": "MOSS LoRA Stack · 风格与控制",
    "FlexibleLoraStack": "LoRA Stack · 风格与控制",
}
WEB_DIRECTORY = "./web"
register_catalog()
