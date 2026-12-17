# Node package

- The root entry point publishes both nodes and the legacy MossLoraStack mapping. Only one copy of the package should be installed. The catalog registers its HTTP routes when ComfyUI imports the module.
- MossLayoutStudio uses an absolute xyxy draft. The compiled layout uses centered yxyx coordinates. Browser-local reference images are excluded from prompts and saved workflows.
- FlexibleLoraStack reads ordered style and control arrays from stack_json. File paths are relative to the LoRA search roots. Aliases live in the ComfyUI system user directory and do not affect execution.
- The example graphs share the seed and model-side stack across both branches. Keep Turbo weights in the separate acceleration branch.
- Both editor views share the same scene textarea and draft caption. Inline edits write layout_json immediately. LoRA tabs only change the visible group. Each list scrolls below a fixed group header.
