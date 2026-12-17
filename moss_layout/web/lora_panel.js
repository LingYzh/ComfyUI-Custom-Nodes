import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const groups = { style: "风格", control: "控制" };
const changes = new EventTarget();
let catalog = { files: [], aliases: {} };
let aliasMode = localStorage.getItem("loraStack.names") === "alias";
let requestId = 0;

async function refresh() {
    const id = ++requestId;
    const response = await api.fetchApi("/moss_layout/loras", { cache: "no-store" });
    if (!response.ok) throw Error("读取 LoRA 列表失败，请刷新");
    const result = await response.json();
    if (id !== requestId) return;
    catalog = result;
    changes.dispatchEvent(new Event("update"));
}

async function saveName(file, alias) {
    const response = await api.fetchApi("/moss_layout/alias", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file, alias })
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "备注保存失败");
    requestId++;
    catalog.aliases = result.aliases;
    changes.dispatchEvent(new Event("update"));
}

function modelFamily(node) {
    // Only walk this stack's upstream MODEL chain, even in multi-model workflows.
    const seen = new Set();
    while (node?.graph && !seen.has(node)) {
        seen.add(node);
        const slot = node.inputs?.findIndex(input => input.type === "MODEL" || input.type === "*");
        if (slot == null || slot < 0) break;
        node = node.getInputNode?.(slot);
        const source = node?.widgets?.find(w => ["unet_name", "ckpt_name", "model_name"].includes(w.name));
        const name = String(source?.value || "");
        if (/moss|oneobsession|miaomiao/i.test(name)) return "MOSS";
        if (/anima/i.test(name)) return "Anima";
        if (/sdxl|stable-diffusion-xl/i.test(name)) return "SDXL";
        if (/flux/i.test(name)) return "Flux";
    }
    return "";
}

function migrate(node) {
    const values = node.widgets_values;
    if (node.type !== "MossLoraStack" || !Array.isArray(values) || values.length < 16) return;
    // A legacy widget driven by a cable cannot be represented by a static row.
    if (node.inputs?.some(i => i.name !== "model" && i.link != null)) return;
    const stack = { style: [], control: [] };
    for (let i = 0; i < 16; i += 4) {
        const [enabled, file, weight, trigger] = values.slice(i, i + 4);
        if (file && file !== "None") stack[i < 8 ? "style" : "control"].push({ file, enabled, weight, trigger });
    }
    node.type = "FlexibleLoraStack";
    node.properties = { ...node.properties, "Node name for S&R": node.type };
    node.inputs = node.inputs?.filter(i => i.name === "model");
    node.widgets_values = [JSON.stringify(stack)];
    delete node.widgets_values_named;
}

function autoTrigger(path) {
    return path.endsWith("Tianliang-v3.safetensors") ? "miao_skin" : "无";
}

const style = `
    * { box-sizing: border-box }
    [hidden] { display: none !important }
    .panel { position: absolute; inset: 0; display: flex; flex-direction: column; overflow: hidden; padding: 0 2px 2px;
        --accent: #77e1ca; background: #1e2b3b;
        color-scheme: dark; font: 16px/1.2 system-ui, "Microsoft YaHei", sans-serif; color: #e5ecf4;
        user-select: none; text-align: left }
    section { --accent: #77e1ca; --tint: #193a39; background: #152030;
        display: grid; flex: 1; min-height: 0; grid-template-rows: auto minmax(0,1fr); margin: 4px 0 0; border: 1px solid #475769;
        border-radius: 12px; overflow: hidden }
    main { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin }
    [role=tablist] { display: flex; gap: 5px; padding: 0 7px }
    [role=tab] { flex: 1 }
    [aria-selected=true] { background: #193a39; border-color: #77e1ca }
    #tab-control[aria-selected=true] { background: #302d4a; border-color: #bbabff }
    section.control { --accent: #bbabff; --tint: #302d4a }
    header { height: 38px; background: var(--tint); padding: 0 12px; display: flex; align-items: center;
        gap: 9px; font-size: 17px; color: var(--accent); font-weight: 650 }
    header::before { content: ""; width: 5px; height: 16px; background: currentColor; border-radius: 4px }
    header span { margin-left: auto; font-weight: 500; font-size: 15px; color: #c9d3df }
    article { display: grid; grid-template-columns: 54px minmax(0,1fr) 118px; align-content: center;
        align-items: center; column-gap: 10px; row-gap: 5px; padding: 8px 10px; min-width: 0 }
    article + article { border-top: 1px solid #354357 }
    article.enabled { background: color-mix(in srgb, var(--tint) 68%, #101a28) }
    select, input, button { font: inherit; color: inherit; min-width: 0; border-radius: 7px;
        border: 1px solid #46556a; background: #202d40; cursor: pointer; height: 30px; padding: 1px 6px }
    select { text-overflow: ellipsis; width: 100% }
    input:not([type=range]) { background: #101824; user-select: text; cursor: text }
    :is(button,select,input):focus-visible { outline: 2px solid var(--accent); outline-offset: 1px }
    :is(select,button):hover { border-color: var(--accent) }
    .toggle { display: flex; justify-content: space-between; align-items: center; height: 27px;
        font-size: 15px; border-radius: 16px; padding: 0 6px; background: #314055; color: #dfe6ef }
    .toggle::before { content: ""; width: 15px; height: 15px; background: currentColor; border-radius: 50% }
    .toggle[aria-checked=true] { flex-direction: row-reverse; background: var(--accent); color: #10202b;
        border-color: transparent; font-weight: 700 }
    .toggle:disabled { opacity: .52; cursor: default }
    .file { font-size: 17px; font-weight: 600 }
    .enabled .file { border-color: var(--accent) }
    .slot { color: #a9bbd0; font-size: 14px; text-align: center; font-variant-numeric: tabular-nums }
    .weight, .trigger { display: flex; gap: 6px; align-items: center; min-width: 0;
        font-size: 15px; white-space: nowrap; color: #bbc9db }
    .weight { justify-content: space-between; padding-left: 4px }
    .weight input { width: 72px; text-align: center; font-size: 17px; color: #f2f6fc; font-variant-numeric: tabular-nums }
    .trigger select, .trigger input { font-size: 15px; height: 26px; flex: 1; width: 0; color: #d7e0f0 }
    .trigger.custom select { flex: 0 0 65px; padding-inline: 2px }
    .slider { margin: 0; padding: 0; height: 20px; width: 100%; accent-color: var(--accent) }
    .bar, .tools, .rename { display: flex; align-items: center; gap: 5px; font-size: 14px }
    .bar { background: #1e2b3b; padding: 5px 7px }
    .bar select { flex: 1 }
    .bar select.names { flex: 0 0 100px }
    .tools, .rename { grid-column: 1 / -1 }
    .tools span { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #b9c9db }
    .tools button { height: 25px; padding: 0 7px; background: transparent }
    .tools button:disabled { opacity: .35; cursor: default }
    .remove:hover { color: #ffc1a8; border-color: currentColor }
    .rename input { flex: 1 }
    .error { font-size: 14px; color: #ffc1a8; padding-inline: 8px }
    header button { color: var(--accent); font-size: 15px; font-weight: 500; background: #10182480 }
    article.warning .slot { color: #ffbc8b; font-weight: 600 }
    @container (max-width: 410px) {
        article { grid-template-columns: 50px minmax(0,1fr) 92px; column-gap: 5px; padding-inline: 5px }
        .weight input { width: 54px; padding-inline: 1px }
        .file, .weight input, .trigger select { font-size: 14px }
    }
`;

function makeRow(label) {
    const el = document.createElement("article");
    el.innerHTML = `
        <button type="button" class="toggle" role="switch" aria-label="${label}启用"></button>
        <select class="file" aria-label="${label}文件"></select>
        <label class="weight">权重<input type="number" step="0.05" min="-10" max="10" aria-label="${label}权重"></label>
        <span class="slot"></span>
        <div class="trigger">触发词
            <select aria-label="${label}触发方式">
                <option value="auto">自动</option>
                <option value="off">不添加</option>
                <option value="custom">手填</option>
            </select>
            <input type="text" aria-label="${label}触发词" placeholder="输入触发词" hidden>
        </div>
        <input type="range" class="slider" aria-label="${label}权重滑块" min="0" max="2" step="0.05" title="快速调整 0 到 2，数值框支持 -10 到 10">
        <div class="tools">
            <span></span>
            <button class="edit">备注</button>
            <button class="up" aria-label="${label}上移" title="上移">↑</button>
            <button class="down" aria-label="${label}下移" title="下移">↓</button>
            <button class="remove" aria-label="${label}移除">移除</button>
        </div>
        <form class="rename" hidden>
            <input type="text" maxlength="120" aria-label="${label}备注名" placeholder="所有工作流共用，留空清除">
            <button type="submit">保存</button><button type="button">取消</button>
        </form>`;
    return el;
}

function mountPanel(node) {
    const widget = node.widgets.find(w => w.name === "stack_json");
    if (!widget) return;
    const host = document.createElement("div");
    // Nodes 2.0 uses an auto-sized grid row. Keep long lists out of its intrinsic height.
    host.style.cssText = "position:relative;width:100%;height:100%;min-height:394px;pointer-events:auto;container-type:size";
    host.contentEditable = "true";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${style}</style><div class="panel" contenteditable="false">
        <div class="bar">
            <select class="filter" aria-label="底模筛选"><option value="auto"></option><option value="all">全部 LoRA</option></select>
            <select class="names" aria-label="名称显示"><option value="file">文件名</option><option value="alias">备注名</option></select>
            <button class="refresh">刷新</button>
        </div>
        <div class="error" role="alert"></div>
        <div role="tablist" aria-label="LoRA 分组">
            ${Object.entries(groups).map(([key, title]) => `<button id="tab-${key}" role="tab"
                aria-controls="group-${key}">${title} LoRA</button>`).join("")}
        </div>
        ${Object.entries(groups).map(([key, title]) => `<section class="${key}" id="group-${key}" role="tabpanel"
            aria-labelledby="tab-${key}"><header>${title} LoRA<span></span><button>＋ 添加${title}</button></header><main></main></section>`).join("")}
    </div>`;
    const get = sel => root.querySelector(sel);
    const names = get(".names"), filter = get(".filter"), panel = get(".panel");
    const report = error => get(".error").textContent = error?.message || "";
    let family, stack, lastValue;
    let writing = false;
    let activeGroup = "style";
    function showGroup(key) {
        activeGroup = key;
        for (const name of Object.keys(groups)) {
            const selected = name === key;
            const tab = get("#tab-" + name);
            tab.setAttribute("aria-selected", String(selected));
            tab.tabIndex = selected ? 0 : -1;
            get("#group-" + name).hidden = !selected;
        }
    }
    for (const key of Object.keys(groups)) {
        const tab = get("#tab-" + key);
        tab.onclick = () => showGroup(key);
        tab.onkeydown = e => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
            e.preventDefault();
            const next = e.key === "Home" ? "style" : e.key === "End" ? "control" : key === "style" ? "control" : "style";
            showGroup(next);
            get("#tab-" + next).focus();
        };
    }
    showGroup(activeGroup);
    function scrollList(e) {
        if (!e.composedPath().includes(panel)) return;
        const list = get("." + activeGroup + " main");
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientHeight : 1;
        list.scrollTop += e.deltaY * unit;
        e.preventDefault();
        e.stopImmediatePropagation();
    }
    // Nodes 2.0 captures wheel events on the graph before widget listeners run.
    window.addEventListener("wheel", scrollList, { capture: true, passive: false });

    function commit(rebuild = true) {
        const raw = JSON.stringify(stack);
        if (raw !== widget.value) {
            writing = true;
            node.graph?.beforeChange?.();
            try {
                lastValue = raw;
                widget.value = raw;
                widget.callback?.(raw, app.canvas, node);
            } finally {
                writing = false;
                node.graph?.afterChange?.();
                node.setDirtyCanvas(true, true);
            }
        }
        if (rebuild) render();
        else status();
    }

    function status() {
        const used = new Set();
        for (const [key, title] of Object.entries(groups)) {
            let count = 0;
            const section = get("." + key);
            const children = section.querySelector("main").children;
            stack[key].forEach(({ file, enabled, weight }, i) => {
                const el = children[i];
                const item = catalog.files.find(f => f.file === file);
                const active = Boolean(enabled && weight && file);
                const warning = !file ? "" : !item ? "缺文件" : active && used.has(file) ? "重复" :
                    enabled && !weight ? "零权重" : item.turbo ? "Turbo" :
                    family && item.family && family !== item.family ? "跨底模" : "";
                if (active) {
                    count++;
                    used.add(file);
                }
                el.classList.toggle("enabled", active);
                el.classList.toggle("warning", !!warning);
                el.querySelector(".slot").textContent = warning || title + (i + 1);
                const toggle = el.querySelector(".toggle");
                toggle.textContent = enabled ? "开" : "关";
                toggle.disabled = !file;
                toggle.setAttribute("aria-checked", String(enabled));
            });
            section.querySelector("header span").textContent = "已启用 " + count + " / " + children.length;
        }
    }

    function render() {
        if (writing) return;
        try {
            stack = JSON.parse(widget.value);
            if (!Array.isArray(stack.style) || !Array.isArray(stack.control)) throw Error();
        } catch {
            report(Error("LoRA 配置格式错误，请检查工作流"));
            return;
        }
        lastValue = widget.value;
        for (const [key, title] of Object.entries(groups)) {
            const list = stack[key];
            const main = get("." + key + " main");
            const scroll = main.scrollTop;
            main.replaceChildren(...list.map((row, i) => {
                const el = makeRow(title + (i + 1));
                const field = sel => el.querySelector(sel);
                const file = field(".file"), weight = field(".weight input"), slider = field(".slider");
                const mode = field(".trigger select"), trigger = field(".trigger input");
                const form = field("form"), alias = field("form input");
                field(".toggle").onclick = () => { row.enabled = !row.enabled; commit(false); };
                file.onchange = () => {
                    row.file = file.value;
                    if (!row.file) row.enabled = false;
                    commit();
                };
                weight.value = row.weight;
                slider.value = row.weight;
                weight.onchange = () => {
                    if (Number.isFinite(weight.valueAsNumber)) row.weight = Math.max(-10, Math.min(10, weight.valueAsNumber));
                    weight.value = slider.value = row.weight;
                    commit(false);
                };
                slider.oninput = () => weight.value = slider.valueAsNumber.toFixed(2);
                slider.onchange = () => { row.weight = slider.valueAsNumber; commit(false); };
                mode.options[0].textContent = "自动 · " + autoTrigger(row.file);
                mode.value = row.trigger?.toLowerCase() === "auto" ? "auto" : row.trigger ? "custom" : "off";
                trigger.hidden = mode.value !== "custom";
                trigger.parentElement.classList.toggle("custom", !trigger.hidden);
                trigger.value = trigger.hidden ? "" : row.trigger;
                mode.onchange = () => {
                    trigger.hidden = mode.value !== "custom";
                    trigger.parentElement.classList.toggle("custom", !trigger.hidden);
                    if (!trigger.hidden) return trigger.focus();
                    row.trigger = mode.value === "auto" ? "auto" : "";
                    commit(false);
                };
                trigger.onchange = () => { row.trigger = trigger.value.trim(); commit(false); };
                for (const input of [weight, trigger]) {
                    input.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) input.blur(); };
                }
                for (const [button, to] of [[".up", i - 1], [".down", i + 1]]) {
                    field(button).disabled = !list[to];
                    field(button).onclick = () => {
                        [list[i], list[to]] = [list[to], list[i]];
                        commit();
                    };
                }
                field(".remove").onclick = () => { list.splice(i, 1); commit(); };
                field(".edit").onclick = () => {
                    alias.value = catalog.aliases[row.file] || "";
                    form.hidden = false;
                    form.scrollIntoView({ block: "nearest" });
                    alias.focus();
                    alias.select();
                };
                field("form button[type=button]").onclick = () => form.hidden = true;
                alias.onkeydown = e => { if (e.key === "Escape") form.hidden = true; };
                form.onsubmit = async e => {
                    e.preventDefault();
                    const button = field("form button");
                    button.disabled = true;
                    try {
                        await saveName(row.file, alias.value);
                        form.hidden = true;
                        report();
                    } catch (err) {
                        report(err);
                    } finally {
                        button.disabled = false;
                    }
                };
                return el;
            }));
            main.scrollTop = scroll;
        }
        options();
    }

    function options() {
        if (!stack || !Array.isArray(stack.style) || !Array.isArray(stack.control)) return;
        family = modelFamily(node);
        names.value = aliasMode ? "alias" : "file";
        filter.options[0].textContent = family ? "按底模 · " + family : "底模未知 · 全部";
        const all = !family || filter.value === "all";
        const files = catalog.files.filter(f => all || (f.family === family && !f.turbo));
        const label = file => (aliasMode && catalog.aliases[file]) || file.split(/[\\/]/).pop();
        const labels = new Map();
        for (const { file } of files) labels.set(label(file), (labels.get(label(file)) || 0) + 1);
        for (const key of Object.keys(groups)) {
            const children = get("." + key + " main").children;
            stack[key].forEach(({ file }, i) => {
                const el = children[i], select = el.querySelector(".file");
                const choices = [new Option("选择 LoRA…", "")];
                // Keep a saved selection visible when the filter or base model changes.
                if (file && !files.some(f => f.file === file)) choices.push(new Option(label(file) + " · 已选", file));
                for (const item of files) {
                    const title = label(item.file);
                    const detail = labels.get(title) > 1 ? " · " + item.file : "";
                    const hint = all ? "  [" + (item.family || "未知") + (item.turbo ? " Turbo" : "") + "]" : "";
                    const option = new Option(title + detail + hint, item.file);
                    option.title = item.file;
                    choices.push(option);
                }
                select.replaceChildren(...choices);
                select.value = file;
                select.title = file;
                const description = el.querySelector(".tools span");
                description.textContent = !file ? "选择文件后启用" : aliasMode ? file : catalog.aliases[file] || file;
                description.title = file;
                el.querySelector(".edit").disabled = !catalog.files.some(f => f.file === file);
            });
        }
        status();
    }

    for (const key of Object.keys(groups)) {
        get("." + key + " header button").onclick = () => {
            stack[key].push({ file: "", enabled: false, weight: 1, trigger: "auto" });
            commit();
            const row = get("." + key + " main").lastElementChild;
            row.parentElement.scrollTop = row.parentElement.scrollHeight;
            row.querySelector(".file").focus({ preventScroll: true });
        };
    }
    names.onchange = () => {
        aliasMode = names.value === "alias";
        localStorage.setItem("loraStack.names", names.value);
        changes.dispatchEvent(new Event("update"));
    };
    filter.onchange = options;
    const reload = () => refresh().then(() => report()).catch(report);
    get(".refresh").onclick = reload;
    for (const name of ["pointerdown", "pointerup", "mousedown", "click", "dblclick", "keydown", "wheel"]) {
        host.addEventListener(name, e => e.stopPropagation());
    }
    widget.hidden = true;
    widget.computeLayoutSize = () => ({ minHeight: 0, maxHeight: 0 });
    widget.computeSize = () => [0, -4];
    const dom = node.addDOMWidget("lora_panel", "MOSS_LORA_PANEL", host, {
        serialize: false, hideOnZoom: false, vueNodeRenderer: "native", getMinHeight: () => 398
    });
    dom.serialize = false;
    function sync() {
        if (!host.isConnected || writing) return;
        if (widget.value !== lastValue) render();
        else if (family !== modelFamily(node)) options();
    }
    changes.addEventListener("update", options);
    host.addEventListener("pointerenter", sync);
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    const timer = setInterval(sync, 1000);
    const removed = node.onRemoved;
    node.onRemoved = function (...args) {
        clearInterval(timer);
        window.removeEventListener("wheel", scrollList, true);
        changes.removeEventListener("update", options);
        observer.disconnect();
        return removed?.apply(this, args);
    };
    node.setSize([Math.max(480, node.size[0]), Math.max(510, node.size[1])]);
    reload();
    // The MODEL cable is resolved only after the new node joins the graph.
    requestAnimationFrame(sync);
}

app.registerExtension({
    name: "MOSS.LoraPanel",
    beforeConfigureGraph(graph) {
        for (const node of graph.nodes || []) migrate(node);
    },
    nodeCreated(node) {
        if (node.comfyClass === "FlexibleLoraStack" || node.constructor.comfyClass === "FlexibleLoraStack") {
            mountPanel(node);
        }
    }
});
