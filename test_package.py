"""Offline smoke tests for a standalone ComfyUI checkout."""

import importlib.util
import json
from pathlib import Path
import sys
import unittest


ROOT = Path(__file__).resolve().parent


class PackageTests(unittest.TestCase):
    def test_checkout_entry(self):
        # ComfyUI loads the package by path, which also permits hyphens in the checkout name.
        spec = importlib.util.spec_from_file_location("ComfyUI-Custom-Nodes", ROOT / "__init__.py")
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        self.addCleanup(sys.modules.pop, spec.name)
        spec.loader.exec_module(module)
        self.assertEqual(set(module.NODE_CLASS_MAPPINGS), set(module.NODE_DISPLAY_NAME_MAPPINGS))
        for key in ("MossLayoutStudio", "FlexibleLoraStack", "MossLoraStack"):
            self.assertIn(key, module.NODE_CLASS_MAPPINGS)
        for script in ("editor.js", "lora_panel.js"):
            self.assertTrue((ROOT / module.WEB_DIRECTORY / script).is_file())

    def test_example_branches(self):
        examples = sorted((ROOT / "example_workflows").glob("*.json"))
        self.assertEqual(len(examples), 4)
        for path in examples:
            graph = json.loads(path.read_text(encoding="utf-8"))
            nodes = {n["id"]: n for n in graph["nodes"]}
            edges = {}
            for link, src, out, dst, inp, _ in graph["links"]:
                self.assertIn(link, nodes[src]["outputs"][out]["links"])
                self.assertEqual(nodes[dst]["inputs"][inp]["link"], link)
                edges[link] = src
            self.assertEqual(nodes[23]["type"], "FlexibleLoraStack")
            self.assertEqual(nodes[24]["type"], "MossLayoutStudio")
            self.assertEqual(nodes[19]["widgets_values"], [4281103, "fixed"])
            for turbo in (False, True):
                with self.subTest(workflow=path.name, turbo=turbo):
                    skip = "on_false" if turbo else "on_true"
                    pending = [9]
                    seen = set()
                    while pending:
                        uid = pending.pop()
                        if uid in seen:
                            continue
                        seen.add(uid)
                        for field in nodes[uid]["inputs"]:
                            if field["name"] != skip and field.get("link") is not None:
                                pending.append(edges[field["link"]])
                    self.assertTrue({1, 17, 18, 19, 22, 23, 24} <= seen)
                    self.assertEqual(seen & {7, 13, 16, 20, 21}, {13, 16, 21} if turbo else {7, 20})
                    prefix = nodes[21 if turbo else 20]["widgets_values"][0]
                    self.assertEqual(prefix.endswith("-Turbo8"), turbo)
