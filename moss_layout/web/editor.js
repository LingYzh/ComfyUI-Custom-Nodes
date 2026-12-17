import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const types = { character: "人物", object: "物品", text: "文字" };
const colors = { character: "#71ddcb", object: "#ffbf72", text: "#c3abff" };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pretty = value => JSON.stringify(value, null, 4);
// Store only the latest reference per layout in this browser. Never serialize images
// into the workflow or the prompt. The model distinguishes the four supplied graphs.
let database;
function localRef(key, value) {
    database ??= new Promise((resolve, reject) => {
        const req = indexedDB.open("moss-layout-refs", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("refs");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return database.then(db => new Promise((resolve, reject) => {
        const tx = db.transaction("refs", value ? "readwrite" : "readonly");
        const store = tx.objectStore("refs");
        const request = value ? store.put(value, key) : store.get(key);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
    }));
}

function layoutIdentity(node) {
    const stack = node.getInputNode?.(0);
    const loader = stack?.getInputNode?.(0) ?? node.graph?.findNodesByType?.("UNETLoader")?.[0] ?? node.graph?.getNodeById(1);
    const model = loader?.widgets?.find(w => w.name === "unet_name")?.value
        || (loader?.type === "UNETLoader" ? loader.widgets?.[0]?.value : null);
    const stringNode = node.graph?.getNodeById(20);
    const prefix = stringNode?.type === "PrimitiveString" ? stringNode.widgets?.[0]?.value : "";
    const key = ["v3", node.id, model || node.graph?.id, prefix || ""].join("/");
    return { key, model, prefix, loaderId: loader?.id, layoutId: node.id, workflowId: node.graph?.id };
}

function latestImage(records, identity) {
    const { model, loaderId, layoutId } = identity;
    for (const [id, record] of Object.entries(records).reverse()) {
        const prompt = record.prompt?.[2];
        if (!record.status?.completed || record.status.status_str !== "success" ||
            prompt?.[layoutId]?.class_type !== "MossLayoutStudio") continue;
        const source = prompt[loaderId]?.inputs?.unet_name;
        if (model && source !== model) continue;
        if (!model && Object.values(prompt).some(n => n.class_type === "UNETLoader")) continue;

        // Only take a saved image downstream of this layout. Ignore unrelated
        // previews, side branches and tasks using the same numeric node IDs.
        function usesLayout(key, visited = new Set()) {
            if (String(key) === String(layoutId)) return true;
            if (!prompt[key] || visited.has(key)) return false;
            visited.add(key);
            return Object.values(prompt[key].inputs).some(link =>
                Array.isArray(link) && link.length === 2 && usesLayout(link[0], visited));
        }
        for (const [key, output] of Object.entries(record.outputs)) {
            const image = output.images?.findLast(im => im.type === "output" && im.filename);
            if (image && usesLayout(key)) return { id, image, time: record.status.messages?.at(-1)?.[1]?.timestamp ?? 0 };
        }
    }
}

// Page through lightweight job summaries only when this layout is absent from
// recent history. Fetch full prompts only for a matching workflow or output folder.
async function olderImage(identity, valid, lastTime) {
    const folder = identity.prefix?.split("/").slice(0, -1).join("/");
    if (!folder && !identity.workflowId) return;
    for (let offset = 0; valid(); offset += 100) {
        const response = await api.fetchApi("/jobs?status=completed&limit=100&offset=" + offset);
        if (!response.ok) return;
        const page = await response.json();
        for (const job of page.jobs) {
            if (!valid()) return;
            if (job.execution_end_time && job.execution_end_time <= lastTime) continue;
            const path = job.preview_output?.subfolder;
            const sameFolder = folder && (path === folder || path === folder.replace("/Layout/", "/Layout/Checks/"));
            if (!sameFolder && !(identity.workflowId && identity.workflowId === job.workflow_id)) continue;
            const result = latestImage(await historyFor(job.id), identity);
            if (result) return result;
        }
        if (!page.pagination?.has_more || !page.jobs.length) return;
    }
}

const recentLimit = 16;
let historyRequest;
async function historyFor(promptId) {
    if (promptId) {
        const response = await api.fetchApi("/history/" + encodeURIComponent(promptId));
        if (!response.ok) throw Error("读取任务失败");
        return response.json();
    }
    if (!historyRequest) {
        historyRequest = api.fetchApi("/history?max_items=" + recentLimit).then(response => response.json())
            .finally(() => { historyRequest = null; });
    }
    return historyRequest;
}


function check(ok, message) {
    if (!ok) throw Error(message);
}

function validSize(w, h) {
    check([w, h].every(v => Number.isInteger(v) && v >= 16 && v <= 16384 && v % 16 === 0),
        "宽高需为 16 的倍数，范围 16–16384");
}

// Work in top-left pixels. Official prompts do not carry canvas dimensions.
function readDraft(raw, width, height, useSourceSize = false) {
    const d = JSON.parse(raw);
    const centered = d.bbox_coord_space === "abs_centralized" && d.bbox_format === "yxyx";
    check(centered || (d.bbox_coord_space === "abs" && d.bbox_format === "xyxy"), "坐标格式应为 abs / xyxy 或 abs_centralized / yxyx");
    const w = centered ? d.width ?? width : d.width;
    const h = centered ? d.height ?? height : d.height;
    validSize(w, h);
    if (useSourceSize) [width, height] = [w, h];
    validSize(width, height);
    check(typeof d.summary?.caption === "string" && Array.isArray(d.items), "缺少 summary.caption 或 items");
    const items = d.items.map((item, i) => {
        const msg = "第 " + (i + 1) + " 个框";
        check(item && Object.hasOwn(types, item.label), msg + " 类型不支持");
        check(["caption", "name", "text"].every(k => item[k] === undefined || typeof item[k] === "string"), msg + " 的名称和内容应为字符串");
        check(Array.isArray(item.bbox) && item.bbox.length === 4 && item.bbox.every(Number.isFinite), msg + " 坐标不完整");
        let [x, y, r, b] = item.bbox;
        if (centered) [x, y, r, b] = [y + w / 2, x + h / 2, b + w / 2, r + h / 2];
        check(0 <= x && x < r && r <= w && 0 <= y && y < b && b <= h, msg + " 越界或宽高无效，请核对画布尺寸");
        const bbox = [Math.floor(x * width / w), Math.floor(y * height / h), Math.ceil(r * width / w), Math.ceil(b * height / h)];
        return { ...item, bbox };
    });
    return { width, height, bbox_coord_space: "abs", bbox_format: "xyxy", summary: d.summary, items };
}

function modelJSON(d) {
    validSize(d.width, d.height);
    check(d.summary.caption.trim(), "请填写全局场景提示词");
    const items = d.items.map(({ name, ...item }, i) => {
        item.caption = [name, item.caption].map(v => v?.trim()).filter(Boolean).join(", ");
        check(item.caption, "请填写第 " + (i + 1) + " 个框的名称或描述");
        if (item.label === "text") check(item.text?.trim(), "请填写第 " + (i + 1) + " 个框要显示的文字");
        const [x, y, r, b] = item.bbox;
        const w = d.width / 2, h = d.height / 2;
        item.bbox = [y - h, x - w, b - h, r - w];
        return item;
    });
    return { summary: d.summary, items, bbox_coord_space: "abs_centralized", bbox_format: "yxyx" };
}

function download(json, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([pretty(json)], { type: "application/json" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

const template = `
<style>
    * { box-sizing: border-box }
    [hidden] { display: none !important }
    dialog { color-scheme: dark; font: 14px/1.45 system-ui, "Microsoft YaHei", sans-serif; color: #e3e9f1;
        background: #161b24; padding: 0; border: 1px solid #475263; border-radius: 17px;
        width: min(1460px, 96vw); height: 92dvh; max-width: 98vw; max-height: 96dvh; overflow: hidden }
    dialog[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto }
    dialog::backdrop { background: #050916bb; backdrop-filter: blur(3px) }
    header, footer, .row, nav { display: flex; align-items: center; gap: 8px; flex-wrap: wrap }
    header, footer { padding: 13px 18px; border-bottom: 1px solid #333d4b }
    footer { border-bottom: none; border-top: 1px solid #333d4b }
    b { font-size: 17px; letter-spacing: .3px }
    small, label, #hint { color: #a8bacd; font-size: 13px }
    .spacer { flex: 1 }
    button, input, textarea, select { font: inherit; background: #242d3b; color: inherit; padding: 7px 10px;
        border: 1px solid #3e4b5f; border-radius: 7px; min-width: 0 }
    button, select { cursor: pointer }
    button:hover, button.active { background: #31434e; border-color: #7ccaba }
    button:disabled { opacity: .42; cursor: default }
    button.primary { color: #102524; background: #7de0ca; font-weight: 650; padding-inline: 22px }
    button.primary:hover { background: #a7f4e5 }
    input:focus, textarea:focus, select:focus { outline: 1px solid #75d9c7 }
    input, textarea { background: #10161f }
    textarea, aside input, aside select { width: 100%; display: block; resize: vertical }
    input[type=number] { padding: 6px; font-variant-numeric: tabular-nums }
    header input { width: 78px }
    input[type=range] { width: 92px; accent-color: #71ddcb; padding: 0 }
    main { display: grid; grid-template-columns: minmax(0,1fr) clamp(308px,30%,415px); min-height: 0 }
    section { display: grid; grid-template-rows: auto minmax(0,1fr) auto; min-height: 0; background: #0e1219 }
    nav { padding: 12px 16px }
    #space { display: grid; place-items: center; overflow: hidden; min-height: 0 }
    #board { position: relative; user-select: none; touch-action: none; isolation: isolate;
        outline: 1px solid #566275; background: #1b2432; cursor: crosshair }
    #ref, #grid, #boxes { position: absolute; inset: 0; width: 100%; height: 100% }
    #ref { object-fit: contain; pointer-events: none }
    #grid { pointer-events: none; background-image: linear-gradient(#bbd3ed25 1px,transparent 1px),
        linear-gradient(90deg,#bbd3ed25 1px,transparent 1px); background-size: 10% 10% }
    #boxes { pointer-events: none }
    .region { pointer-events: auto; position: absolute; cursor: move; outline: 2px solid var(--c);
        background: color-mix(in srgb,var(--c) 9%,transparent) }
    .region.current { z-index: 5; background: color-mix(in srgb,var(--c) 19%,transparent) }
    .region span { color: #0e1b24; background: var(--c); display: inline-block; font-size: 12px; font-weight: 650;
        padding: 3px 6px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none }
    .region i { position: absolute; width: 12px; height: 12px; border: 2px solid #15232c;
        transform: translate(-50%,-50%); border-radius: 3px; background: var(--c) }
    #board.drawing * { pointer-events: none }
    #hint { padding: 12px 16px; text-align: center }
    aside { overflow: auto; border-left: 1px solid #323b4a; padding: 16px 18px }
    aside label { display: block; margin: 12px 0 5px }
    aside > label:first-child { margin-top: 0 }
    #list { max-height: 160px; overflow-y: auto; margin: 10px 0 }
    #list button { width: 100%; display: block; margin: 4px 0; text-align: left; border-left: 4px solid var(--c);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
    .coords { display: grid; gap: 7px; grid-template-columns: repeat(4,minmax(0,1fr)) }
    .coords label { margin: 10px 0 0 }
    .coords input { margin-top: 5px; color: #edf3fa }
    #message { flex: 1; color: #ffbd90; overflow-wrap: anywhere }
    #delete { color: #ffbcae }
    @media(max-width: 760px) { main { grid-template-columns: minmax(0,1fr) 265px } nav, header, footer, aside { padding: 8px } }
    .coords label { display: grid; grid-template-rows: 20px auto; align-content: start; min-width: 0 }
    #follow { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; cursor: pointer; margin: 0 }
    #auto { appearance: none; width: 30px; height: 17px; border: 0; border-radius: 12px; background: #566173;
        padding: 3px; cursor: pointer; margin: 0 }
    #auto::before { display: block; content: ""; background: #fff; height: 11px; width: 11px; border-radius: 100% }
    #auto:checked { background: #248773 }
    #auto:checked::before { transform: translateX(13px) }
    #board:focus-visible { outline: 2px solid #71ddcb }
    #compact, #raw { display: none }
    dialog.inline { position: relative; inset: auto; margin: 0; padding: 0; border-radius: 9px; width: 100%; height: 100%;
        max-width: none; max-height: none; grid-template-rows: auto minmax(0,1fr) auto; text-align: left; user-select: none }
    .inline #compact { display: flex; flex-wrap: wrap; padding: 7px; gap: 6px; align-items: center }
    #compact #scene { flex: 0 0 100% }
    #compact #summary { resize: none; user-select: text }
    .inline.raw #scene { display: none }
    .inline button { padding: 5px 9px; font-size: 14px }
    .inline #compact button.primary { flex: 1 }
    .inline header, .inline aside, .inline footer > :not(#message), .inline #opacity { display: none }
    .inline main { grid-template-columns: minmax(0,1fr) }
    .inline nav { padding: 4px 8px; gap: 6px }
    .inline #hint { font-size: 13px; padding: 5px 2px 9px }
    .inline footer { border: 0; padding: 0 8px }
    .inline #board { margin: 0 }
    .inline .region i { height: 15px; width: 15px }
    .inline .region span { font-size: 14px }
    .inline.raw main { display: none }
    .inline.raw #raw { display: grid; grid-template-rows: minmax(0,1fr) auto; padding: 0 7px 7px; gap: 6px }
    #source { height: 100%; resize: none; font: 14px/1.5 ui-monospace, monospace; user-select: text }
</style>
<dialog aria-label="MOSS 画面布局">
    <div id="compact">
        <div id="scene"><label for="summary">整体场景提示词</label>
            <textarea rows="3" id="summary" disabled></textarea></div>
        <button id="expand" class="primary">展开编辑</button>
        <button id="json">查看 JSON</button>
    </div>
    <div id="raw"><textarea id="source" aria-label="布局 JSON" spellcheck="false"></textarea>
        <div class="row"><small>修改后点应用，返回画布放弃未应用的修改</small><div class="spacer"></div><button id="accept">应用 JSON</button></div>
    </div>
    <header>
        <b>MOSS 画面布局</b><div class="spacer"></div>
        <input id="w" aria-label="画布宽度" type="number" min="16" step="16"> × <input id="h" aria-label="画布高度" type="number" min="16" step="16">
        <button id="import">导入 JSON</button><input hidden type="file" id="file" accept=".json,application/json">
        <button id="export">导出草稿</button><button id="model" title="导出原生布局，名称合入描述，不含下游 LoRA 触发词">导出模型 JSON</button>
    </header>
    <main>
        <section>
            <nav>
                <button id="draw">＋ 画框</button><button id="undo" title="Ctrl+Z">撤销</button><button id="redo" title="Ctrl+Shift+Z / Ctrl+Y">重做</button>
                <label id="follow" title="关闭后锁定当前底图。重新开启将使用最近生成结果"><input id="auto" type="checkbox" checked>跟随出图</label>
                <div class="spacer"></div>
                <button id="bg">选择底图</button><input hidden type="file" id="image" accept="image/png,image/jpeg,image/webp,image/avif">
                <input id="opacity" aria-label="底图透明度" type="range" min="0" max="100" value="75">
                <button id="clear">移除</button>
            </nav>
            <div id="space"><div id="board" tabindex="0" aria-label="布局画布">
                <img id="ref" hidden alt=""><div id="grid"></div><div id="boxes"></div>
            </div></div>
            <div id="hint"></div>
        </section>
        <aside>
            <div id="sceneSlot"></div>
            <label id="count"></label><div id="list"></div>
            <div id="detail">
                <div class="row"><select id="type" aria-label="元素类型" style="flex:1">
                    <option value="character">人物</option><option value="object">物品</option><option value="text">文字</option>
                </select><button id="copy">复制框</button><button id="delete">删除</button></div>
                <label for="name">名称</label><input id="name" placeholder="角色名、物品名或文字样式">
                <label for="caption">详细描述</label><textarea id="caption" rows="4" placeholder="服装、姿态、材质、光线或字体样式"></textarea>
                <div id="literal"><label for="text">实际显示的文字</label><textarea id="text" rows="2"></textarea></div>
                <div class="coords">
                    <label>左 X<input type="number" id="x"></label><label>上 Y<input type="number" id="y"></label>
                    <label>宽<input type="number" id="bw"></label><label>高<input type="number" id="bh"></label>
                </div>
            </div>
        </aside>
    </main>
    <footer><small>底图保存在本机，不参与生成 · Ctrl+Z 撤销 · Ctrl+Y 重做</small><div role="alert" id="message"></div>
        <button id="cancel">取消</button><button class="primary" id="apply">应用布局</button>
    </footer>
</dialog>`;

function attachEditor(node, mount) {
    const widget = key => node.widgets.find(w => w.name === key);
    const host = document.createElement("div");
    // ComfyUI installs its own capture-phase undo handler before extensions.
    // It checks the active shadow host, not the focused field inside the shadow.
    host.contentEditable = "true";
    host.spellcheck = false;
    const ui = host.attachShadow({ mode: "open" });
    ui.innerHTML = template;
    host.style.cssText = "width:100%;height:100%;display:block;min-height:0";
    mount.append(host);
    const $ = id => ui.getElementById(id);
    const dialog = ui.querySelector("dialog");
    dialog.contentEditable = "false";
    const board = $("board");
    let draft, selected = 0, drawing = false, drag = null, url = null;
    let expanded = false, beforeExpand, snapshot, identity;
    let background = null, jobId = null, generation = 0, lastTime = 0;
    const future = [];
    const history = [];
    const current = () => draft.items[selected];
    const message = text => $("message").textContent = text;
    const guard = fn => async event => {
        try {
            message("");
            await fn(event);
        } catch (error) {
            message(error.message);
        }
    };
    const click = (id, fn) => $(id).onclick = guard(fn);
    function save() {
        future.length = 0;
        $("redo").disabled = true;
        history.push([JSON.stringify(draft), selected]);
        if (history.length > 60) history.shift();
        $("undo").disabled = false;
    }
    function fit() {
        if (!draft) return;
        const area = $("space");
        const scale = Math.max(0, Math.min((area.clientWidth - 38) / draft.width, (area.clientHeight - 38) / draft.height));
        board.style.width = draft.width * scale + "px";
        board.style.height = draft.height * scale + "px";
    }
    function drawMode(on) {
        drawing = on;
        board.classList.toggle("drawing", on);
        $("draw").classList.toggle("active", on);
        $("hint").textContent = on ? "拖动新建框，可与已有元素重叠。再点画框取消。" :
            expanded ? "拖空白新建 · 拖框移动 · 拖手柄缩放 · 右侧列表可选中被遮挡的框" :
            "拖动调整 · 双击编辑 · Ctrl+Z 撤销 · " + ($("auto").checked ? (background ? "最近出图 " + (jobId?.slice(0, 6) || "") : "等待出图") : (background ? "底图已锁定" : "手动底图"));
    }
    function title(item, i) {
        return (i + 1) + "  " + types[item.label] + "  " + (item.name || item.text || item.caption || "未命名");
    }
    function position(box, [x, y, r, b]) {
        Object.assign(box.style, {
            left: x / draft.width * 100 + "%", top: y / draft.height * 100 + "%",
            width: (r - x) / draft.width * 100 + "%", height: (b - y) / draft.height * 100 + "%"
        });
    }
    function updateCoords() {
        const [x, y, r, b] = current().bbox;
        ["x", "y", "bw", "bh"].forEach((key, i) => $(key).value = [x, y, r - x, b - y][i]);
    }
    function render() {
        $("w").value = draft.width;
        $("h").value = draft.height;
        $("summary").value = draft.summary.caption;
        $("undo").disabled = !history.length;
        $("redo").disabled = !future.length;
        $("count").textContent = "画面元素  ·  " + draft.items.length;
        $("list").replaceChildren();
        $("boxes").replaceChildren();
        draft.items.forEach((item, i) => {
            const btn = document.createElement("button");
            btn.textContent = title(item, i);
            btn.classList.toggle("active", i === selected);
            btn.style.setProperty("--c", colors[item.label]);
            btn.onclick = () => { selected = i; drawMode(false); render(); };
            $("list").append(btn);
            const box = document.createElement("div");
            box.className = "region";
            box.dataset.index = i;
            box.style.setProperty("--c", colors[item.label]);
            position(box, item.bbox);
            const label = document.createElement("span");
            label.textContent = btn.textContent;
            box.append(label);
            if (i === selected) {
                box.classList.add("current");
                for (const dir of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
                    const handle = document.createElement("i");
                    handle.dataset.dir = dir;
                    handle.style.left = dir.includes("w") ? "0" : dir.includes("e") ? "100%" : "50%";
                    handle.style.top = dir.includes("n") ? "0" : dir.includes("s") ? "100%" : "50%";
                    handle.style.cursor = dir + "-resize";
                    box.append(handle);
                }
            }
            $("boxes").append(box);
        });
        $("detail").hidden = !current();
        if (current()) {
            $("type").value = current().label;
            $("literal").hidden = current().label !== "text";
            for (const key of ["name", "caption", "text"]) $(key).value = current()[key] ?? "";
            updateCoords();
        }
        fit();
    }

    function point(e) {
        const r = board.getBoundingClientRect();
        return [clamp(Math.round((e.clientX - r.left) * draft.width / r.width), 0, draft.width),
            clamp(Math.round((e.clientY - r.top) * draft.height / r.height), 0, draft.height)];
    }
    board.onpointerdown = e => {
        if (e.button !== 0 || drag) return;
        e.preventDefault();
        board.focus({ preventScroll: true });
        board.setPointerCapture(e.pointerId);
        const target = e.target.closest(".region");
        const [x, y] = point(e);
        const action = drawing || !target ? "create" : e.target.dataset.dir || "move";
        if (action !== "create") selected = Number(target.dataset.index);
        drag = { id: e.pointerId, action, x, y, start: current()?.bbox.slice(), changed: false };
        render();
    };
    board.onpointermove = e => {
        if (e.pointerId !== drag?.id) return;
        const [x, y] = point(e);
        const { action, start } = drag;
        const dx = x - drag.x, dy = y - drag.y;
        if (!drag.changed) {
            if (action === "create" ? Math.abs(dx) < 3 || Math.abs(dy) < 3 : !dx && !dy) return;
            save();
            drag.changed = true;
            if (action === "create") {
                selected = draft.items.length;
                draft.items.push({ label: "object", name: "", caption: "", bbox: [0, 0, 1, 1] });
                render();
            }
        }
        if (action === "create") {
            current().bbox = [Math.min(x, drag.x), Math.min(y, drag.y), Math.max(x, drag.x), Math.max(y, drag.y)];
        } else {
            let [l, t, r, b] = start;
            if (action === "move") {
                const mx = clamp(dx, -l, draft.width - r), my = clamp(dy, -t, draft.height - b);
                current().bbox = [l + mx, t + my, r + mx, b + my];
            } else {
                if (action.includes("w")) l = clamp(l + dx, 0, r - 1);
                if (action.includes("e")) r = clamp(r + dx, l + 1, draft.width);
                if (action.includes("n")) t = clamp(t + dy, 0, b - 1);
                if (action.includes("s")) b = clamp(b + dy, t + 1, draft.height);
                current().bbox = [l, t, r, b];
            }
        }
        position($("boxes").children[selected], current().bbox);
        updateCoords();
    };
    board.onlostpointercapture = e => {
        if (drag?.id !== e.pointerId) return;
        let created = false;
        if (drag.action === "create" && drag.changed) {
            const [x, y, r, b] = current().bbox;
            if (r <= x || b <= y) {
                draft.items.pop();
                selected = 0;
                history.pop();
            } else created = true;
            drawMode(false);
        }
        const edited = drag.changed;
        drag = null;
        render();
        if (created && !expanded) expand(true);
        if (created) $("name").focus();
        else if (edited && !expanded) commit();
    };
    for (const key of ["summary", "name", "caption", "text"]) {
        $(key).onfocus = () => $(key).dataset.fresh = "yes";
        $(key).oninput = () => {
            if ($(key).dataset.fresh) {
                save();
                delete $(key).dataset.fresh;
            }
            if (key === "summary") {
                draft.summary.caption = $(key).value;
                if (!expanded) writeDraft();
            } else {
                current()[key] = $(key).value;
                const label = title(current(), selected);
                $("boxes").children[selected].firstChild.textContent = label;
                $("list").children[selected].textContent = label;
            }
        };
    }
    $("type").onchange = () => {
        save();
        current().label = $("type").value;
        if (current().label !== "text") delete current().text;
        render();
    };
    for (const key of ["bw", "bh", "x", "y"]) {
        $(key).onchange = () => {
            save();
            let [x, y, w, h] = ["x", "y", "bw", "bh"].map(k => Math.round(Number($(k).value)));
            w = clamp(w, 1, draft.width);
            h = clamp(h, 1, draft.height);
            x = clamp(x, 0, draft.width - (key === "bw" ? 1 : w));
            y = clamp(y, 0, draft.height - (key === "bh" ? 1 : h));
            current().bbox = [x, y, Math.min(x + w, draft.width), Math.min(y + h, draft.height)];
            render();
        };
    }
    $("w").onchange = $("h").onchange = guard(() => {
        try {
            const resized = readDraft(pretty(draft), Number($("w").value), Number($("h").value));
            save();
            draft = resized;
        } finally { render(); }
    });
    click("draw", () => drawMode(!drawing));
    function restore(from, to) {
        if (!from.length || drag) return;
        to.push([JSON.stringify(draft), selected]);
        const [raw, index] = from.pop();
        draft = JSON.parse(raw);
        selected = index;
        render();
        if (!expanded) writeDraft();
    }
    click("undo", () => restore(history, future));
    click("redo", () => restore(future, history));
    click("copy", () => {
        save();
        const item = structuredClone(current());
        const [x, y, r, b] = item.bbox;
        const dx = r + 24 <= draft.width ? 24 : -Math.min(x, 24);
        const dy = b + 24 <= draft.height ? 24 : -Math.min(y, 24);
        item.bbox = [x + dx, y + dy, r + dx, b + dy];
        selected = draft.items.push(item) - 1;
        render();
        if (!expanded) commit();
    });
    click("delete", () => {
        save();
        draft.items.splice(selected, 1);
        selected = Math.max(0, selected - 1);
        render();
        if (!expanded) commit();
    });

    function setBackground(file, id = null) {
        if (url) URL.revokeObjectURL(url);
        background = file;
        jobId = id;
        $("hint").title = identity?.model || "";
        $("ref").hidden = $("clear").disabled = $("opacity").disabled = !file;
        url = file ? URL.createObjectURL(file) : null;
        if (url) $("ref").src = url;
        else $("ref").removeAttribute("src");
        drawMode(drawing);
    }
    function persistRef() {
        if (!identity) return;
        localRef(identity.key, { follow: $("auto").checked, background, jobId, time: lastTime, opacity: $("opacity").value })
            .catch(() => message("本机无法保存底图，本次页面仍可使用"));
    }
    async function follow(promptId) {
        if (!$("auto").checked || !identity || !host.isConnected) return;
        const ticket = generation;
        const valid = () => ticket === generation && $("auto").checked && host.isConnected;
        try {
            const records = await historyFor(promptId);
            let result = latestImage(records, identity);
            if (!result && !promptId && Object.keys(records).length === recentLimit && valid()) {
                result = await olderImage(identity, valid, lastTime);
            }
            // Some servers broadcast success before the history record is committed.
            if (!result && promptId && valid()) {
                await new Promise(resolve => setTimeout(resolve, 600));
                result = latestImage(await historyFor(promptId), identity);
            }
            if (!result || !valid() || jobId === result.id || result.time < lastTime) return;
            const { filename, subfolder, type } = result.image;
            const response = await api.fetchApi("/view?" + new URLSearchParams({ filename, subfolder, type }));
            if (!response.ok) throw Error("未找到最近生成的图片");
            const file = await response.blob();
            if (!valid() || result.time < lastTime) return;
            lastTime = result.time;
            setBackground(file, result.id);
            persistRef();
        } catch {
            if (valid()) message("暂时无法读取最近出图，可重新开启跟随重试");
        }
    }
    async function loadReference(next) {
        identity = next;
        lastTime = 0;
        const ticket = ++generation;
        $("auto").checked = true;
        setBackground(null);
        const stored = await localRef(next.key).catch(() => null);
        if (ticket !== generation) return;
        if (stored) {
            $("auto").checked = stored.follow;
            lastTime = stored.time || 0;
            $("opacity").value = stored.opacity || 75;
            $("opacity").oninput();
            setBackground(stored.background, stored.jobId);
        }
        await follow();
    }
    function manual(file) {
        generation++;
        $("auto").checked = false;
        setBackground(file);
        persistRef();
    }
    $("auto").onchange = () => {
        generation++;
        drawMode(drawing);
        persistRef();
        if ($("auto").checked) follow();
    };
    $("ref").onerror = () => { setBackground(null); message("底图无法解码"); };
    $("opacity").oninput = () => $("ref").style.opacity = Number($("opacity").value) / 100;
    $("opacity").onchange = persistRef;
    $("opacity").oninput();
    click("bg", () => $("image").click());
    click("clear", () => manual(null));
    $("image").onchange = guard(async () => {
        const file = $("image").files[0];
        $("image").value = "";
        if (!file) return;
        const probe = new Image();
        probe.src = URL.createObjectURL(file);
        try {
            await probe.decode();
            manual(file);
        } finally { URL.revokeObjectURL(probe.src); }
    });
    click("import", () => $("file").click());
    $("file").onchange = guard(async () => {
        const file = $("file").files[0];
        $("file").value = "";
        if (!file) return;
        const next = readDraft(await file.text(), draft.width, draft.height, true);
        save();
        draft = next;
        $("summary").disabled = false;
        selected = 0;
        render();
    });
    click("export", () => download(draft, "MOSS-" + draft.width + "x" + draft.height + ".draft.json"));
    click("model", () => {
        check(draft.items.length, "无框时仅使用全局提示词，请先添加元素或导出草稿");
        download(modelJSON(draft), "MOSS-" + draft.width + "x" + draft.height + ".model.json");
    });
    function commit() {
        modelJSON(draft);
        writeDraft();
    }
    function writeDraft() {
        const raw = pretty(draft);
        snapshot = [draft.width, draft.height, raw];
        node.graph?.beforeChange?.();
        for (const [name, value] of [["width", draft.width], ["height", draft.height], ["layout_json", raw]]) {
            const w = widget(name);
            if (w.value === value) continue;
            w.value = value;
            w.callback?.(value, app.canvas, node);
        }
        node.graph?.afterChange?.();
        node.setDirtyCanvas(true, true);
    }

    function toggleJSON(show) {
        dialog.classList.toggle("raw", show);
        $("json").textContent = show ? "返回画布" : "查看 JSON";
        $("expand").disabled = show;
        if (show) $("source").value = widget("layout_json").value;
        else fit();
    }
    click("json", () => toggleJSON(!dialog.classList.contains("raw")));
    click("accept", () => {
        const next = readDraft($("source").value, draft.width, draft.height, true);
        modelJSON(next);
        save();
        draft = next;
        $("summary").disabled = false;
        selected = 0;
        commit();
        toggleJSON(false);
        render();
    });

    function expand(created = false) {
        if (expanded || drag) return;
        const previous = created ? history.pop() : [JSON.stringify(draft), selected];
        beforeExpand = { previous, history: history.slice(), future: future.slice() };
        if (created) history.push(previous);
        expanded = true;
        $("sceneSlot").append($("scene"));
        dialog.removeAttribute("open");
        dialog.classList.remove("inline");
        document.body.append(host);
        host.style.cssText = "display:contents";
        dialog.showModal();
        drawMode(false);
        render();
        board.focus({ preventScroll: true });
    }
    function collapse(apply) {
        if (!expanded) return;
        if (apply) commit();
        else {
            draft = JSON.parse(beforeExpand.previous[0]);
            selected = beforeExpand.previous[1];
            history.splice(0, history.length, ...beforeExpand.history);
            future.splice(0, future.length, ...beforeExpand.future);
        }
        expanded = false;
        $("compact").prepend($("scene"));
        beforeExpand = null;
        dialog.close();
        host.style.cssText = "width:100%;height:100%;display:block;min-height:0";
        mount.append(host);
        dialog.classList.add("inline");
        dialog.open = true;
        drawMode(false);
        render();
        board.focus({ preventScroll: true });
    }
    click("apply", () => collapse(true));
    click("cancel", () => collapse(false));
    click("expand", () => expand());
    dialog.oncancel = e => { e.preventDefault(); collapse(false); };
    board.ondblclick = () => expand();

    // Only intercept shortcuts while this editor owns focus. Text fields keep
    // native input history. One pointer gesture creates exactly one undo step.
    function keydown(e) {
        if (!e.composedPath().includes(host)) return;
        const target = e.composedPath()[0];
        const typing = target.matches?.("textarea,select,input:not([type=checkbox]):not([type=range])");
        if (typing || e.isComposing || e.altKey || drag || dialog.classList.contains("raw")) return;
        const key = e.key.toLowerCase();
        const ctrl = e.ctrlKey || e.metaKey;
        const directions = { arrowup: [0, -1], arrowdown: [0, 1], arrowleft: [-1, 0], arrowright: [1, 0] };
        let action;
        if (ctrl && key === "z") action = e.shiftKey ? "redo" : "undo";
        else if (ctrl && key === "y") action = "redo";
        else if (ctrl && key === "d" && current()) action = "copy";
        else if (!ctrl && (key === "delete" || key === "backspace") && current()) action = "delete";
        else if (!ctrl && Object.hasOwn(directions, key) && current() && target === board) action = "nudge";
        else return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (action !== "nudge") return $(action).click();
        const [dx, dy] = directions[key], step = e.shiftKey ? 10 : 1;
        const [l, t, r, b] = current().bbox;
        const x = clamp(dx * step, -l, draft.width - r), y = clamp(dy * step, -t, draft.height - b);
        if (!x && !y) return;
        if (!e.repeat) save();
        current().bbox = [l + x, t + y, r + x, b + y];
        render();
        if (!expanded) commit();
    }
    dialog.onkeydown = e => e.stopPropagation();
    host.addEventListener("focusin", () => window.addEventListener("keydown", keydown, true));
    host.addEventListener("focusout", () => window.removeEventListener("keydown", keydown, true));
    for (const name of ["pointerdown", "pointermove", "pointerup", "dblclick", "mousedown", "click"]) {
        host.addEventListener(name, event => event.stopPropagation());
    }
    function sync() {
        if (expanded || !host.isConnected || !node.graph || !widget("layout_json")) return;
        const values = ["width", "height", "layout_json"].map(key => widget(key).value);
        if (!snapshot || values.some((value, i) => value !== snapshot[i])) {
            try {
                draft = readDraft(values[2], +values[0], +values[1]);
                $("summary").disabled = false;
                message("");
            } catch (error) {
                $("summary").disabled = true;
                draft = { width: 1024, height: 1024, bbox_coord_space: "abs", bbox_format: "xyxy", summary: { caption: "" }, items: [] };
                message(error.message + "。请点查看 JSON 修正。");
            }
            snapshot = values;
            history.length = future.length = 0;
            selected = 0;
            render();
        }
        const next = layoutIdentity(node);
        if (next.key !== identity?.key) loadReference(next);
    }

    dialog.classList.add("inline");
    dialog.open = true;
    const observer = new ResizeObserver(() => { sync(); fit(); });
    observer.observe($("space"));
    drawMode(false);
    const refresh = () => requestAnimationFrame(sync);
    // Vue may mount before all links are resolved. Re-read after graph setup.
    const configured = node.onAfterGraphConfigured;
    node.onAfterGraphConfigured = function (...args) {
        const result = configured?.apply(this, args);
        refresh();
        return result;
    };
    for (const key of ["width", "height", "layout_json"]) {
        const w = widget(key);
        const previous = w.callback;
        w.callback = function (...args) {
            const result = previous?.apply(this, args);
            refresh();
            return result;
        };
    }
    const onSuccess = e => {
        if (!host.isConnected || !$("auto").checked) return;
        sync();
        const id = e.detail?.prompt_id;
        if (id) setTimeout(() => follow(id), 250);
    };
    api.addEventListener("execution_success", onSuccess);
    const onRemoved = node.onRemoved;
    node.onRemoved = function (...args) {
        generation++;
        observer.disconnect();
        window.removeEventListener("keydown", keydown, true);
        api.removeEventListener("execution_success", onSuccess);
        if (url) URL.revokeObjectURL(url);
        if (expanded) host.remove();
        return onRemoved?.apply(this, args);
    };
    refresh();
}

app.registerExtension({
    name: "MOSS.LayoutStudio",
    nodeCreated(node) {
        if (node.comfyClass !== "MossLayoutStudio" && node.constructor.comfyClass !== "MossLayoutStudio") return;
        // Keep the original three widgets in order for old workflows and API jobs.
        const source = node.widgets.find(w => w.name === "layout_json");
        source.hidden = true;
        source.computeLayoutSize = () => ({ minHeight: 0, maxHeight: 0 });
        source.computeSize = () => [0, -4];
        const mount = document.createElement("div");
        mount.style.cssText = "width:100%;height:100%;min-height:350px;pointer-events:auto";
        const canvas = node.addDOMWidget("layout_canvas", "MOSS_CANVAS", mount, {
            serialize: false, hideOnZoom: false, vueNodeRenderer: "native", getMinHeight: () => 380
        });
        canvas.serialize = false;
        attachEditor(node, mount);
        node.setSize([Math.max(490, node.size[0]), Math.max(600, node.size[1])]);
    }
});
