import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Exercise the frontend's record selection without opening ComfyUI or using the network.
const source = readFileSync(new URL("./moss_layout/web/editor.js", import.meta.url), "utf8");
const records = new Map();
const pages = new Map();
const api = {
    async fetchApi(path) {
        const data = path.startsWith("/jobs?")
            ? pages.get(Number(path.split("offset=")[1]))
            : records.get(path.split("/").pop());
        return { ok: Boolean(data), json: async () => data };
    }
};
const { latestImage, olderImage } = vm.runInNewContext(
    source.slice(source.indexOf("function latestImage"), source.indexOf("function check(")) +
        "\n({ latestImage, olderImage })",
    { api }
);
const identity = { model: "OO", loaderId: 1, layoutId: 24, prefix: "MOSS/Layout/OO/MOSS" };
function record(model, id, success = true) {
    const graph = {
        "1": { class_type: "UNETLoader", inputs: { unet_name: model } },
        "24": { class_type: "MossLayoutStudio", inputs: {} },
        "4": { inputs: { text: ["24", 0] } },
        "9": { inputs: { images: ["4", 0] } },
        "99": { inputs: { images: ["1", 0] } }
    };
    const image = { type: "output", filename: id + ".png", subfolder: "MOSS/Layout/" + model };
    return {
        prompt: [0, id, graph], status: { completed: true, status_str: success ? "success" : "error" },
        outputs: { "9": { images: [image] }, "99": { images: [{ type: "output", filename: "unrelated.png" }] } }
    };
}
const recent = { first: record("OO", "first"), next: record("OO", "next"),
    failed: record("OO", "failed", false), other: record("MiaoMiao", "other") };
assert.equal(latestImage(recent, identity).image.filename, "next.png");
assert.equal(latestImage({ other: recent.other }, identity), undefined);
delete recent.next.outputs["9"];
assert.equal(latestImage(recent, identity).id, "first");
records.set("first", { first: recent.first });
pages.set(0, { jobs: [{ id: "other", preview_output: { subfolder: "MOSS/Layout/MiaoMiao" } }],
    pagination: { has_more: true } });
pages.set(100, { jobs: [{ id: "first", preview_output: { subfolder: "MOSS/Layout/Checks/OO" } }],
    pagination: { has_more: false } });
assert.equal((await olderImage(identity, () => true, 0)).id, "first");
assert.equal(await olderImage(identity, () => false, 0), undefined);
console.log("OK: model and branch isolation, newest success, pagination, cancellation");
