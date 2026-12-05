// 导入素材（2026-11-25 用户定）：外部视频 / 图片序列 / 图片做成一个图层（后端 importlayer.py）。
// 有透明通道直接用；没有就写要抠的东西，导入时在素材上跑 SAM（可选 MatAnyone2 柔边、颜色匹配）。
// 时间：项目第几帧出现，播完之后消失 / 停在最后一帧 / 循环。导入后在最上层，前后顺序在图层面板里拖。
let impInfo = null;
let impSeq = 0;

function openImport() {
  if (!S.pid || !S.d) return;
  impInfo = null;
  $("#impPath").value = "";
  $("#impName").value = "";
  $("#impText").value = "";
  $("#impInfo").textContent = T("选一个文件");
  $("#impSamBox").hidden = true;
  $("#impStart").max = S.d.n - 1;
  $("#impStart").value = Math.min(S.i || 0, S.d.n - 1);
  $("#impTail").value = "hide";
  $("#impGo").disabled = true;
  $("#importDlg").hidden = false;
}

async function impProbe() {
  const path = $("#impPath").value.trim().replace(/^"|"$/g, "");
  const seq = ++impSeq;
  impInfo = null;
  $("#impGo").disabled = true;
  if (!path) { $("#impInfo").textContent = T("选一个文件"); $("#impSamBox").hidden = true; return; }
  let i;
  try { i = await api("/api/import_probe", { json: { path } }); } catch (e) {
    if (seq === impSeq) $("#impInfo").textContent = e.message;
    return;
  }
  if (seq !== impSeq) return;                                       // 路径又改了：用最新的
  impInfo = i;
  const en = uiLanguage === "en";
  const kind = { video: T("视频"), seq: T("图片序列"), image: T("图片") }[i.kind];
  const len = i.kind === "video" ? (en ? ` · ${+i.fps.toFixed(3)} fps · ${i.n} frames` : ` · ${+i.fps.toFixed(3)} fps · ${i.n} 帧`)
    : i.kind === "seq" ? (en ? ` · ${i.n} images` : ` · ${i.n} 张`) : "";
  $("#impInfo").textContent = `${kind} · ${i.w} × ${i.h}${len} · ` + (i.alpha ? T("有透明通道，直接用") : T("没有透明通道：用 SAM 抠出来"));
  $("#impSamBox").hidden = i.alpha;
  if (!$("#impName").value.trim()) $("#impName").value = i.name.replace(/\.[^.]+$/, "").replace(/[_\-.]?\d+$/, "") || i.name;
  if (i.kind === "image") $("#impTail").value = "hold";            // 单张图：一直在
  impSync();
}

function impSync() {
  $("#impGo").disabled = !impInfo || (!impInfo.alpha && !$("#impText").value.trim());
}

$("#impPath").addEventListener("change", impProbe);
$("#impPath").addEventListener("keydown", (e) => { if (e.key === "Enter") impProbe(); });
$("#impText").addEventListener("input", impSync);
$("#impPick").onclick = async () => {
  try {
    const r = await api("/api/local/layer-picker", { method: "POST" });
    if (!r.path) return;
    $("#impPath").value = r.path;
    impProbe();
  } catch (e) { setLog(e.message, true); }
};
api("/api/has_nodes?names=MatAnyone2").then((r) => {
  if (r.MatAnyone2) return;
  $("#impMatte").checked = false;
  $("#impMatte").disabled = true;
}).catch(() => {});
$("#impGo").onclick = async () => {
  if (!impInfo || !S.pid) return;
  const body = {
    path: $("#impPath").value.trim().replace(/^"|"$/g, ""), name: $("#impName").value.trim(),
    start: Math.max(0, Math.min(S.d.n - 1, parseInt($("#impStart").value, 10) || 0)), tail: $("#impTail").value,
    text: impInfo.alpha ? "" : $("#impText").value.trim(), matte: $("#impMatte").checked && !$("#impMatte").disabled,
    color_match: $("#impColor").checked,
  };
  $("#impGo").disabled = true;
  try {
    await api(`/api/p/${S.pid}/import_layer`, { json: body });
    $("#importDlg").hidden = true;
    watchJob();
  } catch (e) { setLog(e.message, true); impSync(); }
};
