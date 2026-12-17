import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock

from moss_layout.layout import compile_layout
from moss_layout.lora import active_slots, available, SLOTS, FlexibleLoraStack, legacy_stack, active_rows
from moss_layout.catalog import save_alias, read_aliases, family


class StackTests(unittest.TestCase):
    def test_order_and_triggers(self):
        files = [f"group/{i}.safetensors" for i in range(24)]
        rows = [{"file": f, "enabled": True, "weight": 0.75, "trigger": "night"} for f in files]
        rows[-1]["trigger"] = "blue"
        stack = json.dumps({"style": rows[:12], "control": rows[12:]})
        paths, nodes = Mock(), Mock()
        paths.get_filename_list.return_value = files
        loader = nodes.LoraLoaderModelOnly.return_value
        loader.load_lora_model_only.side_effect = lambda model, f, weight: (model + [(f, weight)],)
        with patch.dict("sys.modules", folder_paths=paths, nodes=nodes):
            model, triggers = FlexibleLoraStack().apply([], stack)
        self.assertEqual(model, [(f, 0.75) for f in files])
        self.assertEqual(triggers, "night, blue")

    def test_migration(self):
        name = "Artists/MOSS/Tianliang-v3.safetensors"
        stack = legacy_stack([False, "x", 1, "auto", True, name, 0.9, "auto",
                              False, "None", 1, "auto", True, "pose", 0, "turn"])
        self.assertEqual([len(stack[k]) for k in ("style", "control")], [2, 1])
        self.assertEqual(list(active_rows(json.dumps(stack), {name})), [(name, 0.9, "miao_skin")])
        stack["control"][0].update(weight=1, file=name)
        with self.assertRaisesRegex(ValueError, "重复"):
            list(active_rows(json.dumps(stack), {name}))
        with self.assertRaisesRegex(ValueError, "文件"):
            list(active_rows(json.dumps(stack), set()))

    def test_shared_names(self):
        files = ["Artists/MOSS/a.safetensors", "Artists/Anima/a.safetensors"]
        self.assertEqual(list(map(family, files)), ["MOSS", "Anima"])
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "test" / "names.json"
            for f in files:
                save_alias(path, files, f, family(f))
            self.assertEqual(read_aliases(path), dict(zip(files, ["MOSS", "Anima"])))
            save_alias(path, files, files[0], " ")
            self.assertEqual(read_aliases(path), {files[1]: "Anima"})
            with self.assertRaises(ValueError):
                save_alias(path, files, "../unlisted", "invalid")


class LayoutTests(unittest.TestCase):
    def setUp(self):
        self.data = {
            "width": 1536, "height": 1024,
            "bbox_coord_space": "abs", "bbox_format": "xyxy",
            "summary": {"caption": "海边的夜晚", "meta": ["poster"], "canvas": "single"},
            "items": [
                {"label": "character", "caption": "一位旅人", "bbox": [176, 224, 800, 864]},
                {"label": "object", "caption": "灯笼", "bbox": [900.1, 30, 1000.2, 181]},
                {"label": "text", "caption": "招牌", "text": "明月\n海上", "bbox": [0, 0, 1536, 128]},
            ],
        }

    def render(self, w=1536, h=1024):
        return compile_layout(json.dumps(self.data), w, h)

    def test_guide_and_roundtrip(self):
        encoded = self.render()
        parsed = json.loads(encoded)
        self.assertEqual(parsed["items"][0]["bbox"], [-288, -592, 352, 32])
        self.assertEqual(parsed["items"][1]["bbox"], [-482, 132, -331, 233])
        self.assertEqual(parsed["items"][2]["text"], "明月\n海上")
        self.assertEqual(parsed["summary"], self.data["summary"])
        self.assertEqual(compile_layout(encoded, 1536, 1024), encoded)
        self.assertNotIn("width", parsed)

    def test_resize(self):
        self.assertEqual(json.loads(self.render(768, 1024))["items"][0]["bbox"], [-288, -296, 352, 16])

    def test_caption_only(self):
        self.data["items"] = []
        self.assertEqual(self.render(), "海边的夜晚")

    def test_invalid(self):
        for box in (None, [0, 0, 1], [0, 0, 1537, 1], [0, 0, 0, 1], [0, 0, True, 2], [1, 2, 3, float('nan')]):
            with self.subTest(box=box), self.assertRaisesRegex(ValueError, "元素 1"):
                self.data["items"][0]["bbox"] = box
                self.render()

    def test_missing_text(self):
        del self.data["items"][2]["text"]
        with self.assertRaisesRegex(ValueError, "元素 3.text"):
            self.render()

    def test_invalid_mode_and_dimension(self):
        with self.assertRaises(ValueError):
            self.render(901, 512)
        self.data["bbox_format"] = "yxyx"
        with self.assertRaises(ValueError):
            self.render()

    def test_editor_and_trigger(self):
        self.data["items"][0]["name"] = "Taihou"
        data = json.loads(compile_layout(json.dumps(self.data), 1536, 1024, "miao_skin"))
        self.assertEqual(data["summary"]["caption"], "miao_skin, 海边的夜晚")
        self.assertEqual(data["items"][0]["caption"], "Taihou, 一位旅人")
        self.assertNotIn("name", data["items"][0])
        self.data["items"][1].update(name="灯笼", caption="")
        self.assertEqual(json.loads(self.render())["items"][1]["caption"], "灯笼")

    def test_lora_slots(self):
        style = "Artists/MOSS/Tianliang-v3.safetensors"
        choices = available([style, "Artists/Anima/Askzy.safetensors", "base_8step_turbo_lora_v1b.safetensors"])
        self.assertEqual(choices, ["None", style])
        settings = {}
        for slot in SLOTS:
            settings[slot] = "None"
            settings[slot + "_on"] = False
            settings[slot + "_weight"] = 1.0
            settings[slot + "_trigger"] = "auto"
        settings.update(style_2=style, style_2_weight=0.9)
        self.assertEqual(list(active_slots(settings)), [])
        settings.update(style_2_on=True, control_2="pose.safetensors", control_2_on=True, control_2_trigger="pose")
        self.assertEqual(list(active_slots(settings)), [(style, 0.9, "miao_skin"), ("pose.safetensors", 1.0, "pose")])
        settings["control_2"] = style
        with self.assertRaisesRegex(ValueError, "重复"):
            list(active_slots(settings))
        settings.update(style_2_weight=0.0, control_2_trigger="")
        self.assertEqual(list(active_slots(settings)), [(style, 1.0, "")])


if __name__ == "__main__":
    unittest.main()
