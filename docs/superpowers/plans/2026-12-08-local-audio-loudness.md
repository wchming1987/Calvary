# 本地音频上传响度调节 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改动后端的前提下，新增「上传本地音频」入口，浏览器本地解码后进入现有响度弹窗，完整复用手动/自动增益、试听与 MP3 导出。

**Architecture:** 纯前端。把「数据来源（URL / 本地 File）」与「拿到 AudioBuffer 后的处理」分离：`audio-processing.js` 抽出内部 `decodeArrayBuffer` 并新增 `decodeAudioFile`；`app.js` 将 `openLoudness` 拆为 `openLoudnessFromItem` / `openLoudnessFromFile` 两个薄入口与一个共享 `mountLoudness` 内核。下游分析、增益、试听、编码零改动。

**Tech Stack:** 原生 ES Module、Web Audio API（`File.arrayBuffer` + `decodeAudioData`）、node:test、Playwright MCP、ffprobe、自托管 lamejs。

**对应设计文档：** `docs/superpowers/specs/2026-12-08-local-audio-loudness-design.md`

**范围冻结（仅 5 个文件）：**
- `static/audio/audio-processing.js`
- `tests/audio/audio-processing.test.js`
- `static/index.html`
- `static/styles.css`
- `static/app.js`

禁止改动：后端、`fly.toml`、CSP（`app.py`）、依赖清单、`static/vendor/`。

---

## Task 1: audio-processing 解码层重构 + decodeAudioFile（TDD）

**Files:**
- Modify: `static/audio/audio-processing.js:27-33`
- Test: `tests/audio/audio-processing.test.js`

- [ ] **Step 1: 在测试文件顶部 import 中加入 decodeAudioFile**

修改 `tests/audio/audio-processing.test.js` 第 3-5 行的 import：

```js
import {
  analyzeBuffer, decodeAudioFile, fetchAndDecode, planManual, planAuto, previewWithGain,
} from "../../static/audio/audio-processing.js";
```

- [ ] **Step 2: 在文件末尾追加 decodeAudioFile 的失败测试**

```js
test("decodeAudioFile 读取本地 File 的 arrayBuffer 并交给 decodeAudioData 解码", async () => {
  const ctx = ensureFakeCtx();
  const decoded = fakeBuffer([new Float32Array([0.7, -0.7])]);
  ctx.decoded = decoded;

  let decodeArg = null;
  const originalDecode = ctx.decodeAudioData.bind(ctx);
  ctx.decodeAudioData = (arg) => {
    decodeArg = arg;
    return originalDecode();
  };

  const sentBuffer = new ArrayBuffer(16);
  const fakeFile = { arrayBuffer: async () => sentBuffer };
  try {
    const result = await decodeAudioFile(fakeFile);
    assert.equal(result, decoded);          // 返回解码产物
    assert.equal(decodeArg, sentBuffer);    // arrayBuffer 的结果被送入解码
  } finally {
    ctx.decodeAudioData = originalDecode;
  }
});
```

- [ ] **Step 3: 运行测试，确认新用例如期失败**

Run: `node --test tests/audio/audio-processing.test.js 2>&1 | grep -E "decodeAudioFile|fail"`
Expected: FAIL，报 `decodeAudioFile is not a function`（导出尚不存在）。

- [ ] **Step 4: 重构 audio-processing.js，抽 decodeArrayBuffer 并新增 decodeAudioFile**

将 `static/audio/audio-processing.js` 第 27-33 行的 `fetchAndDecode` 整体替换为：

```js
// 内部统一解码入口：确保上下文 running 后解码 ArrayBuffer，供网络与本地两条路径复用
async function decodeArrayBuffer(arrayBuffer) {
  const ctx = await ensureRunningContext();
  return ctx.decodeAudioData(arrayBuffer);
}

export async function fetchAndDecode(url, { signal } = {}) {
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new Error(`源站响应异常（HTTP ${resp.status}）`);
  return decodeArrayBuffer(await resp.arrayBuffer());
}

// 读取本机 File 并在浏览器内解码；本地读取非网络请求，不接收 signal，过期由调用方代际令牌丢弃
export async function decodeAudioFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  return decodeArrayBuffer(arrayBuffer);
}
```

- [ ] **Step 5: 运行 audio-processing 测试，确认全部通过**

Run: `node --test tests/audio/audio-processing.test.js 2>&1 | grep -E "ℹ (tests|pass|fail)"`
Expected: `tests` 数比原来多 1，`pass` 等于总数，`fail 0`。

- [ ] **Step 6: 跑前端全套，确认 fetchAndDecode 重构无回归**

Run: `node --test tests/audio/ 2>&1 | grep -E "ℹ (tests|pass|fail)"`
Expected: `tests 30`、`pass 30`、`fail 0`。

- [ ] **Step 7: 提交**

```bash
node --check static/audio/audio-processing.js
git add static/audio/audio-processing.js tests/audio/audio-processing.test.js
git commit -m "feat(audio): 抽统一解码入口并新增 decodeAudioFile 支持本地文件"
```

---

## Task 2: index.html 上传入口与 styles.css 布局

**Files:**
- Modify: `static/index.html:47-52`（`.example-row` 所在 section）
- Modify: `static/styles.css:203-211`（`.example-row` 区块附近）

- [ ] **Step 1: 在 index.html 的 `.example-row` 闭合 `</div>` 之后、`</section>` 之前插入上传区**

定位 `static/index.html` 中 example-row 结束（第 51 行 `</div>`）与 section 结束（第 52 行 `</section>`）之间，插入：

```html
      <div class="upload-row">
        <input
          type="file"
          id="audio-file-input"
          class="visually-hidden"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac"
        />
        <button id="upload-audio-btn" class="btn btn--ghost" type="button">上传本地音频调响度</button>
      </div>
```

- [ ] **Step 2: 在 styles.css 的 `.example-row__hint` 规则之后新增 .upload-row**

在 `static/styles.css` 第 211 行 `.example-row__hint { ... }` 之后追加：

```css
.upload-row {
  display: flex;
  justify-content: center;
  margin-top: 14px;
}
```

- [ ] **Step 3: 确认 DOM 锚点存在且无内联事件（符合 CSP）**

Run: `grep -n "audio-file-input\|upload-audio-btn\|upload-row" static/index.html static/styles.css`
Expected: index.html 出现 input 与 button 各一次，styles.css 出现 `.upload-row`；button 无 `onclick` 属性。

- [ ] **Step 4: 暂不单独提交**，与 Task 3 的 app.js 接线组成一个完整可用的 UI 提交（避免出现「按钮存在但点击无响应」的中间提交）。

---

## Task 3: app.js 拆共享内核、上传接线、焦点管理与版本号 bump

**Files:**
- Modify: `static/app.js:6`（版本号）
- Modify: `static/app.js:280-342`（响度状态与 openLoudness）
- Modify: `static/app.js:191-193`（事件委托调用点）
- Modify: `static/app.js:450-460`（closeLoudness 焦点）
- Modify: `static/index.html:7,116`（两处静态资源版本号）

- [ ] **Step 1: bump ASSET_VERSION 常量**

`static/app.js` 第 6 行：

```js
  const ASSET_VERSION = "20261208-1";
```

- [ ] **Step 2: 新增 loudTriggerBtn 状态变量**

在 `static/app.js` 第 282 行 `let loudAbort = null;` 之后新增一行：

```js
  let loudTriggerBtn = null; // 记录本次打开弹窗的来源按钮，关闭时归还焦点
```

- [ ] **Step 3: 用三个函数替换原 openLoudness**

将 `static/app.js` 现有整个 `async function openLoudness(item, triggerBtn) { ... }`（第 302-342 行）替换为下面四个函数：

```js
  // 弹窗加载态的统一样板：记录来源按钮、禁用、显示弹窗并移入焦点
  function showLoudLoading(triggerBtn, statusText) {
    loudTriggerBtn = triggerBtn;
    triggerBtn.disabled = true;
    loudModal.hidden = false;
    loudModal.querySelector(".modal__close").focus();
    loudBody.hidden = true;
    loudStatus.hidden = false;
    loudStatus.textContent = statusText;
  }

  // 两个音频模块始终成对按需加载，抽成单点避免两条入口重复模板串
  function loadAudioModules() {
    return Promise.all([
      import(`/static/audio/audio-processing.js?v=${ASSET_VERSION}`),
      import(`/static/audio/mp3-encoder.js?v=${ASSET_VERSION}`),
    ]);
  }

  // 共享渲染内核：两条入口解码成功后的唯一收口，token 过期则放弃
  function mountLoudness({ item, buffer, processing, encoder, token }) {
    if (token !== loudReqSeq) return;
    const analysis = processing.analyzeBuffer(buffer);
    loudCtx = { item, processing, encoder, buffer, analysis, mode: "manual", plan: null, previewHandle: null };
    loudArtist.textContent = item.artist || "";
    loudOrig.textContent = `${analysis.estLufs.toFixed(1)} LUFS*`;
    loudPeak.textContent = fmtDb(analysis.peakDbfs);
    loudStatus.hidden = true;
    loudBody.hidden = false;
    loudGain.value = "0";
    loudGainVal.textContent = "0 dB";
    loudWarn.hidden = true;
    resetSegmentToManual();
    refreshPlan();
  }

  // 链接条目入口：保留 abort/signal 与网络解码
  async function openLoudnessFromItem(item, triggerBtn) {
    const token = ++loudReqSeq;
    if (loudAbort) loudAbort.abort();
    loudAbort = new AbortController();
    const signal = loudAbort.signal;
    showLoudLoading(triggerBtn, "正在加载音频…");
    loudArtist.textContent = item.artist || "";
    try {
      const [processing, encoder] = await loadAudioModules();
      if (token !== loudReqSeq) return;
      const buffer = await processing.fetchAndDecode(item.download_url, { signal });
      mountLoudness({ item, buffer, processing, encoder, token });
    } catch (err) {
      if (token !== loudReqSeq || err.name === "AbortError") return;
      loudStatus.textContent = `音频处理初始化失败：${err.message}`;
    } finally {
      triggerBtn.disabled = false;
    }
  }

  // 本地文件入口：本地读取非网络请求，不挂 signal，仅靠 token 丢弃过期结果
  async function openLoudnessFromFile(file, triggerBtn) {
    const token = ++loudReqSeq;
    showLoudLoading(triggerBtn, "正在解码本地音频…");
    const item = { title: file.name.replace(/\.[^.]+$/, ""), artist: "本地文件" };
    loudArtist.textContent = item.artist;
    try {
      const [processing, encoder] = await loadAudioModules();
      if (token !== loudReqSeq) return;
      const buffer = await processing.decodeAudioFile(file);
      mountLoudness({ item, buffer, processing, encoder, token });
    } catch (err) {
      if (token !== loudReqSeq) return;
      loudStatus.textContent = `本地音频解码失败：${err.message}，请确认格式受浏览器支持`;
    } finally {
      triggerBtn.disabled = false;
    }
  }
```

- [ ] **Step 4: 更新事件委托调用点**

将 `static/app.js` 第 191-193 行的：

```js
    } else if (btn.dataset.action === "loudness") {
      openLoudness(item, btn);
    }
```

改为：

```js
    } else if (btn.dataset.action === "loudness") {
      openLoudnessFromItem(item, btn);
    }
```

- [ ] **Step 5: 接上上传按钮与文件输入事件**

在响度模块元素引用区（`const loudSliderWrap = ...` 第 278 行之后）新增两个元素引用：

```js
  const uploadBtn = document.getElementById("upload-audio-btn");
  const fileInput = document.getElementById("audio-file-input");
```

并在 `closeLoudness` 函数定义之前新增上传接线：

```js
  uploadBtn.addEventListener("click", () => {
    fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = ""; // 立即清空，允许重复选择同一个文件
    if (!file) return;     // 用户在系统选择器取消：no-op
    openLoudnessFromFile(file, uploadBtn);
  });
```

- [ ] **Step 6: 改造 closeLoudness 归还焦点**

将 `static/app.js` 现有 `closeLoudness`（第 450-460 行）替换为：

```js
  function closeLoudness() {
    loudReqSeq += 1; // 先使在飞的加载旧链 token 失效，避免其回来后写隐藏弹窗或覆盖 loudCtx
    if (loudAbort) {
      loudAbort.abort(); // 取消仍在飞的解码请求，释放网络
      loudAbort = null;
    }
    stopPreview();
    loudModal.hidden = true;
    loudCtx = null;
    // 焦点优先还给本次来源按钮；按钮已不在 DOM 时兜底回提取按钮
    if (loudTriggerBtn && document.contains(loudTriggerBtn)) {
      loudTriggerBtn.focus();
    } else {
      extractBtn.focus();
    }
    loudTriggerBtn = null;
  }
```

- [ ] **Step 7: 同步 index.html 两处静态资源版本号**

将 `static/index.html` 第 7 行与第 116 行的 `?v=20261207-2` 全部改为 `?v=20261208-1`。

- [ ] **Step 8: 语法检查与版本号一致性核对**

Run:
```bash
node --check static/app.js
grep -rn "20261207-2" static/ && echo "!!!旧号残留" || echo "无旧号残留 OK"
grep -rn "20261208-1" static/app.js static/index.html
```
Expected: `node --check` 无输出（通过）；无旧号；新号在 app.js 出现 1 次、index.html 出现 2 次。

- [ ] **Step 9: 提交完整 UI 功能**

```bash
git add static/index.html static/styles.css static/app.js
git commit -m "feat(audio): 新增本地上传入口并拆分响度共享内核，bump 资源版本号至 20261208-1"
```

---

## Task 4: 全量本地回归

**Files:** 无修改，仅验证。

- [ ] **Step 1: 四个前端 JS 语法检查**

Run:
```bash
for f in static/app.js static/audio/loudness-math.js static/audio/audio-processing.js static/audio/mp3-encoder.js; do node --check "$f" && echo "OK $f"; done
```
Expected: 四行均打印 OK。

- [ ] **Step 2: 前端 node:test 全套**

Run: `node --test tests/audio/ 2>&1 | grep -E "ℹ (tests|pass|fail)"`
Expected: `tests 30`、`pass 30`、`fail 0`。

- [ ] **Step 3: 后端 pytest 全套（验证零后端改动无回归）**

Run: `.venv/bin/python -m pytest -q 2>&1 | tail -2`
Expected: `20 passed`。

- [ ] **Step 4: 确认改动文件范围未越界**

Run: `git show --stat HEAD~1 HEAD | grep -E "static/|tests/"`
Expected: 仅出现范围冻结的 5 个文件，无 `app.py`、`fly.toml`、`requirements.txt`、`vendor/`。

---

## Task 5: Playwright 端到端客观取证

**Files:** 无修改（浏览器验证）。本地服务必须用 `run_in_background:true` 启动，结束时 StopCommand。

- [ ] **Step 1: 后台启动本地服务并确认健康**

Run（后台）: `.venv/bin/python -m flask --app app run --port 8013`
然后: `curl -fsS --max-time 10 http://127.0.0.1:8013/api/health`
Expected: 返回 `{"status":"ok"...}`。

- [ ] **Step 2: 生成真实 WAV 测试文件**

Run:
```bash
node -e '
const fs=require("fs");
const sr=44100, dur=0.5, n=sr*dur;
const dataLen=n*2;
const buf=Buffer.alloc(44+dataLen);
buf.write("RIFF",0); buf.writeUInt32LE(36+dataLen,4); buf.write("WAVE",8); buf.write("fmt ",12);
buf.writeUInt32LE(16,16); buf.writeUInt16LE(1,20); buf.writeUInt16LE(1,22);
buf.writeUInt32LE(sr,24); buf.writeUInt32LE(sr*2,28); buf.writeUInt16LE(2,32); buf.writeUInt16LE(16,34);
buf.write("data",36); buf.writeUInt32LE(dataLen,40);
for(let i=0;i<n;i++){const s=Math.round(0.4*Math.sin(2*Math.PI*440*i/sr)*32767);buf.writeInt16LE(s,44+i*2);}
fs.writeFileSync("/tmp/local-upload.wav",buf);
console.log("wav bytes:",buf.length);
'
```
Expected: 打印 `wav bytes:` 约 44144。

- [ ] **Step 3: 导航并上传文件，断言弹窗进入可读状态**

用 Playwright MCP：`playwright_navigate` 到 `http://127.0.0.1:8013/`，然后 `playwright_upload_file` 对选择器 `#audio-file-input` 上传 `/tmp/local-upload.wav`。
再用单次 `playwright_evaluate` 轮询（避免跨工具时序误判）：

```js
new Promise((resolve) => {
  const t = setInterval(() => {
    const body = document.getElementById("loud-body");
    if (body && !body.hidden) {
      clearInterval(t);
      resolve(JSON.stringify({
        opened: true,
        artist: document.getElementById("loud-artist").textContent,
        orig: document.getElementById("loud-orig").textContent,
        peak: document.getElementById("loud-peak").textContent,
      }));
    }
    const status = document.getElementById("loud-status");
    if (!status.hidden && /失败/.test(status.textContent)) { clearInterval(t); resolve(JSON.stringify({ opened: false, err: status.textContent })); }
  }, 80);
  setTimeout(() => { clearInterval(t); resolve(JSON.stringify({ opened: false, err: "timeout" })); }, 8000);
})
```
Expected: `opened: true`，`artist` 为「本地文件」，`orig` 含 `LUFS*`，`peak` 含 `dB`。

- [ ] **Step 4: 校验动态模块带版本号加载**

`playwright_evaluate`：
```js
JSON.stringify(performance.getEntriesByType("resource").map(e=>e.name).filter(u=>u.includes("audio-processing")||u.includes("mp3-encoder")))
```
Expected: 两个 URL 均含 `?v=20261208-1`。

- [ ] **Step 5: 导出 MP3 并捕获 Blob，落盘后 ffprobe 核验**

先 `playwright_evaluate` 安装捕获补丁：
```js
(() => {
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { window.__cap = blob; return orig(blob); };
  return "patched";
})()
```
点击 `#loud-export`，单次 `playwright_evaluate` 轮询等 `window.__cap`，读取其 `size`/`type` 与首两字节（期望 `ff fb`），并把内容 base64 存到 `window.__b64`。
取回 base64（`playwright_evaluate` 返回 `window.__b64`），落盘：
```bash
node -e '
const fs=require("fs");
const raw=fs.readFileSync(process.argv[1],"utf8");
const b64=(raw.match(/[A-Za-z0-9+/=]{1000,}/g)||[]).reduce((a,b)=>b.length>a.length?b:a,"");
fs.writeFileSync("/tmp/local-export.mp3",Buffer.from(b64,"base64"));
console.log("bytes:",fs.statSync("/tmp/local-export.mp3").size);
' <上一步 MCP 输出文件路径>
ffprobe -v error -show_entries format=format_name,duration,bit_rate:stream=codec_name,channels,sample_rate -of default=noprint_wrappers=1 /tmp/local-export.mp3
```
Expected: `codec_name=mp3`、`channels=1`、`bit_rate=128000`、duration 约 0.5、format_name=mp3。

- [ ] **Step 6: 坏文件友好报错验证**

关闭弹窗后，`playwright_evaluate` 构造一个损坏 File 并直接走 change 流程：
```js
(async () => {
  const bad = new File([new Uint8Array([0,1,2,3,4,5,6,7])], "broken.mp3", { type: "audio/mpeg" });
  const dt = new DataTransfer();
  dt.items.add(bad);
  const input = document.getElementById("audio-file-input");
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return "dispatched";
})()
```
单次 `playwright_evaluate` 轮询 `#loud-status`：
```js
new Promise((resolve) => {
  const t = setInterval(() => {
    const s = document.getElementById("loud-status");
    if (!s.hidden && /本地音频解码失败/.test(s.textContent)) { clearInterval(t); resolve(s.textContent); }
  }, 80);
  setTimeout(() => { clearInterval(t); resolve("timeout"); }, 8000);
})
```
Expected: 返回以「本地音频解码失败：」开头的中文提示，且 `#loud-body` 仍 hidden。

- [ ] **Step 7: 键盘焦点环验证**

`playwright_press_key` Tab 直到 `document.activeElement.id === "upload-audio-btn"`，`playwright_evaluate` 读取：
```js
(() => { const el = document.activeElement; const cs = getComputedStyle(el); return JSON.stringify({ id: el.id, fv: el.matches(":focus-visible"), outline: cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor }); })()
```
Expected: `id` 为 `upload-audio-btn`、`fv: true`、outline 为 2px solid 的 `--accent-strong`（rgb(242, 182, 92)）。

- [ ] **Step 8: 控制台与 CSP 核验**

`playwright_console_logs`：Expected 无 JS 异常、无 CSP 违规（`Permissions-Policy: browsing-topics` 弃用警告可忽略）。

- [ ] **Step 9: 关闭浏览器、停服务、清理临时文件**

`playwright_close`；StopCommand 停掉 Step 1 的后台服务；`rm -f /tmp/local-upload.wav /tmp/local-export.mp3`。

---

## Task 6: 推送、部署与线上独立取证

**Files:** 无修改。遵循 `calvary-release-loop` 与 `git-commit-push`。

- [ ] **Step 1: 确认工作区只含本功能的两个提交且无未跟踪敏感物**

Run: `git status --short && git log --oneline -3`
Expected: 工作区干净；最近两条为本功能提交（解码层、UI 入口），其前为 spec 提交 `1da748c`。

- [ ] **Step 2: 推送 main 并做三方哈希取证**

Run:
```bash
git push origin main
bash .trae/skills/git-commit-push/scripts/verify-push.sh main
```
Expected: 本地 HEAD、本地 origin/main、远端实时引用三个哈希完全一致，脚本打印「✅ 三方一致」。

- [ ] **Step 3: 后台部署 Fly**

Run（后台，等完成通知，不轮询）: `make fly-deploy`
Expected: 结尾 `DEPLOY_EXIT=0`；日志含「应用 calvary 已存在，继续部署流程」；depot 443 超时属平台瞬时故障，重试即可；8.8.8.8:53 UDP DNS 警告无害。

- [ ] **Step 4: 线上三项独立取证**

Run:
```bash
fly status --app calvary | sed -n '2,11p'
curl -fsS --max-time 45 https://calvary.fly.dev/api/health; echo
curl -fsS --max-time 30 https://calvary.fly.dev/ -o /tmp/live-index.html
grep -o "v=20261208-1" /tmp/live-index.html | sort -u
curl -fsS --max-time 30 "https://calvary.fly.dev/static/audio/audio-processing.js?v=20261208-1" -o /tmp/live-ap.js
shasum -a 256 /tmp/live-ap.js static/audio/audio-processing.js | awk '{print $1}'
shasum -a 256 /tmp/live-index.html static/index.html | awk '{print $1}'
rm -f /tmp/live-index.html /tmp/live-ap.js
```
Expected:
1. `fly status` VERSION 较之前递增、镜像 ID 更新、机器 good；
2. health 返回 `{"status":"ok"}`；
3. index.html 仅含 `v=20261208-1` 无旧号；两组 SHA-256 各自两行完全相同（线上与本地 HEAD 逐字节一致）。

- [ ] **Step 5: 终态确认**

Run: `git status --short && git rev-list --left-right --count origin/main...HEAD`
Expected: 工作区干净、ahead/behind 为 `0 0`。向用户汇报 VERSION/镜像、health、三方哈希与 SHA-256 比对结果。
