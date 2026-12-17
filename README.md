# ComfyUI Custom Nodes

一组可以单独使用、也能串联的 ComfyUI 自定义节点。用画布为 MOSS Image 编排画面，用动态列表管理多款模型侧 LoRA。

| 在节点搜索中输入 | 用途 | 输出 |
| --- | --- | --- |
| `MossLayoutStudio` | 拖框、描述人物和物品、安排文字位置，编译 MOSS 布局提示词 | 提示词、宽度、高度 |
| `FlexibleLoraStack` | 按底模筛选 LoRA，分组调节权重、顺序和触发词 | 模型、触发词 |

## 安装

在 ComfyUI 的 `custom_nodes` 目录打开终端，执行以下命令。

```sh
git clone https://github.com/LingYzh/ComfyUI-Custom-Nodes.git
```

重启 ComfyUI，再按 Ctrl+F5 刷新页面。节点使用 ComfyUI 自带的 Python 环境，前端无需构建。更新时在仓库目录运行 `git pull --ff-only`，然后重启并刷新。

如果已手动安装旧版 `custom_nodes/moss_layout`，请先将旧目录备份到 `custom_nodes` 之外。重复安装会导致节点及接口重复注册。

## 运行第一个示例

将 [example_workflows](example_workflows/) 里与现有底模对应的一份 JSON 拖入 ComfyUI。示例需要支持 MOSS Image、Flux2 潜空间及 ComfySwitchNode 的 ComfyUI 版本。仓库不含模型权重。

| 工作流 | 默认底模文件 | Turbo 分支使用的 LoRA |
| --- | --- | --- |
| 01 · MOSS Image Base | `moss_image_base_int8_convrot.safetensors` | Helives v1b |
| 02 · MOSS Image SFT | `moss_image_sft_int8_convrot.safetensors` | MOSS SFT Turbo |
| 03 · One Obsession Base v2 | `OneObsession_BASE_v2-INT8.safetensors` | Helives v1b |
| 04 · MiaoMiao Harem v1.1 | `MiaoMiao_Harem_MOSS_1.1_INT8.safetensors` | Helives v1b |

1. 在 `models/diffusion_models` 中放入对应底模，确认模型加载器已选中它。
2. 四个示例共用 `models/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors` 和 `models/vae/flux2-vae_small.safetensors`。文件在子目录或名称不同的情况下，请重新选择。
3. Turbo 权重放入 `models/loras`。Helives v1b 对应 `base_8step_turbo_lora_v1b.safetensors`，SFT 对应 `moss_sft_turbo_v1_comfy_fused_qkv.safetensors`。若缺少加速权重且工作流校验报错，可先使用下文的手动接线方式，仅连接常规采样器。
4. 在布局节点移动示例中的人物和灯笼，点「运行」。示例初始尺寸为 1024 × 1024，种子为 4281103，Turbo 与风格 LoRA 默认关闭。需要快速预览时，打开单独的 Turbo 开关可切到 8 步采样链。

## 使用画布

1. 可直接在节点内移动和缩放，松手后写回布局。节点顶部的「整体场景提示词」可直接编辑，输入即写入正向提示词使用的布局。双击画布或点「展开编辑」也可在右侧编辑同一段文字。点「查看 JSON」单独显示原始内容。编辑后点「应用 JSON」确认，点「返回画布」放弃未应用的 JSON 修改。
2. 拖动空白区域新建框。需要在已有元素内部画框时先点「＋ 画框」。框内拖动可平移，边角和边中点拖动可缩放。若互相遮挡，从右侧列表选中对应元素。坐标栏可输入精确的左、上、宽、高。修改顶部画布尺寸时所有框跟随缩放。
3. 选择人物、物品或文字，分别填写名称和详细描述，模型收到的 caption 会合并两者。文字框还须填实际文字，支持换行。局部景物可使用物品框。可复制、删除框或撤销编辑。
4. 「导出草稿」保留宽高、名称、描述和左上角坐标，可再次导入编辑。「导出模型 JSON」合并名称与描述并输出官方中心坐标，独立于 LoRA 触发词。可直接从编辑器导入两种 JSON。模型 JSON 无尺寸时使用编辑器当前宽高。空布局仅有全局提示词，仍可导出草稿。
5. 在大画布点「应用布局」写回节点，然后按需保存工作流。取消会放弃弹窗中的布局编辑。底图设置独立保存。生成图片在 `output/MOSS/Layout/<模型目录>`。

## 底图与快捷键

「跟随出图」默认开启。打开工作流时按布局节点和底模寻找最近的成功出图，新任务完成后自动更新。没有历史或缓存时显示空白网格。关闭后冻结当前底图，之后出图不会覆盖。手选本机图片或移除底图也会关闭跟随。再次开启会恢复使用最新生成结果。大画布内可调整透明度。

底图等比居中，仅供参照，不参与采样。底图、透明度和开关按节点、底模和输出前缀保存在当前浏览器的 IndexedDB 中。手选图片不会上传、写进工作流或随 PNG 导出。刷新后仍保留，切换浏览器、域名或端口时本地缓存独立。清理站点数据会清空缓存。

点击或拖动框后可以使用下列快捷键。输入文字时使用输入框自带的撤销。

| 快捷键 | 作用 |
| --- | --- |
| Ctrl+Z | 撤销上一次画布操作，单次拖动只算一步 |
| Ctrl+Y 或 Ctrl+Shift+Z | 重做 |
| Ctrl+D | 复制选中框 |
| Delete 或 Backspace | 删除选中框 |
| 方向键 / Shift+方向键 | 移动 1 / 10 个画布像素 |
| Esc | 取消大画布的布局编辑 |

## 风格与控制 LoRA

在加载器中搜索 `FlexibleLoraStack` 或「LoRA Stack · 风格与控制」。输入和第一个输出都是 MODEL，第二个输出是触发词 STRING，可接到布局节点的 triggers。四份模板预选 Askzy V1（1.0）和天凉多喝防冻液 V3（0.9），默认关闭，控制组为空。新建节点的两组都为空。

1. 切换「风格 LoRA」或「控制 LoRA」标签，点当前组的添加按钮。鼠标滚轮滚动当前列表，添加按钮始终可见。先选文件再开左侧开关。用 ↑ ↓ 调整组内顺序，「移除」仅从列表中移除此行。执行时从上到下先风格后控制，实际叠加数量受内存、显存和模型兼容性限制。
2. 默认「按底模」依据相连的模型加载器、LoRA 路径及可识别的权重元数据筛选。切到「全部 LoRA」可查看未识别、其他底模和专用 Turbo 文件。筛选只影响候选列表，已选文件会保留。底模未识别时显示全部。将新文件放入服务器 `models/loras` 后点面板「刷新」。选择前请核对兼容性。
3. 点每行「备注」编辑名称，保存即对同一台服务器的其他工作流生效，清空并保存可删除。使用顶部「文件名 / 备注名」切换，未设置备注的项回退到文件名。鼠标悬停可核对路径。显示偏好保存在当前浏览器。备注按 LoRA 相对路径保存在服务器 `user/__moss_layout/lora-names.json`，移动或改名后需重新设置。其他设备已打开的页面可点「刷新」读取更新。
4. 右侧滑块快速设置 0 到 2 的权重，数值框可输入 -10 到 10 的值，按回车确认。关闭或零权重的行跳过。同一文件重复启用会提示「重复」，出图前请关闭其中一项。
5. 触发词可选「自动」「不添加」「手填」。自动模式直接显示将添加的词，手填后按回车或点击别处确认。此处只影响当前行。

触发词设为 `auto` 时仅针对 Tianliang-v3 自动加入 `miao_skin`。可手填覆盖或清空以禁用。启用时由后端合入全局描述，保持布局 JSON 有效。所有槽依次作用于同一模型，常规与 Turbo 共用。独立 Turbo 开关会自动使用对应模型的加速 LoRA 和采样链。

两组都加载模型侧 LoRA。需要深度图、姿态图或额外条件输入的适配器仍需专门的条件节点。模板中的 Turbo 已有独立开关，请避免再从全部列表叠加相同的加速 LoRA。

旧版 `MossLoraStack` 的静态槽位在打开工作流时转换为列表。使用外部连线控制旧槽位的图和旧 API 调用继续使用原节点。新版 API 输入 `stack_json` 为 JSON 字符串，示例如下。只保存文件路径、开关、权重和触发词，备注不参与采样。

```json
{
    "style": [
        {"file": "Artists/MOSS/Askzy-v1.safetensors", "enabled": true, "weight": 1, "trigger": "auto"}
    ],
    "control": []
}
```

## 手动接线

在 ComfyUI 搜索 `MossLayoutStudio` 或 `MOSS Layout Studio`。将 `prompt` 连到正向 CLIP Text Encode 的 `text`，把 `width`、`height` 分别连到 EmptyFlux2LatentImage 的同名输入。两条采样分支共用同一份正向条件。负面提示词保持独立，需要渲染文字时请移除负面提示词中的 text。

## 坐标和输入

- 画面总描述写在 `summary.caption`。人物框选 `character`，物体选 `object`，文字选 `text`。每个框至少要写 `name` 或 `caption`。文字框还要填写实际显示的 `text`，允许换行。清空 items 数组时仅传递总描述。
- `layout_json` 接受两种 [MOSS 官方格式](https://github.com/OpenMOSS/MOSS-Image/blob/main/USERGUIDE.md#layout-prompts-experimental)。草稿使用 `abs` 和 `xyxy`，以左上角为原点，提供原始 width、height。改变节点尺寸时自动按横纵比例分别缩放。宽高都取 16 的倍数。
- 模型 JSON 使用 `abs_centralized` 和 `yxyx`，以画布中心为原点，依次写上、左、下、右。此格式通常不含原分辨率，粘贴时应先把节点宽高设为原画布大小。不要把两种坐标混用。
- 示例中人物占左侧，灯笼在右上方。布局是一种提示，服装边缘、文字和其他细节可能超出框的范围。

## 测试

在仓库根目录运行以下命令，测试不需要 GPU 或模型文件。

```sh
python -B -m unittest discover -v
node --check moss_layout/web/editor.js
node --check moss_layout/web/lora_panel.js
node test_editor.mjs
```

这些检查覆盖包入口、布局转换、LoRA 列表、备注存储、工作流连线和历史图片匹配。实际拖框和采样需要在 ComfyUI 中验证。
