# ComfyUI Custom Nodes

The repository root is a ComfyUI package. Its entry point exposes Python node mappings and serves JavaScript from `moss_layout/web`. The browser modules import ComfyUI's own scripts. There is no build step.

Use UTF-8, four spaces and relative imports. Keep the node identifiers and serialized widget order stable. Preserve legacy workflows and keep model weights, local paths, user data and generated images out of Git.

Run these checks at the repository root after relevant edits.

```sh
python -B -m unittest discover -v
node --check moss_layout/web/editor.js
node --check moss_layout/web/lora_panel.js
node test_editor.mjs
```

For UI changes, also test inside ComfyUI. Check both sampler branches when modifying workflows. Keep `.Codex/memory/architecture.md` and the public documentation in sync with changes.
