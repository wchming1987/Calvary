/* 拾音 · 媒体提取器前端逻辑 */
(function () {
  "use strict";

  // 静态资源缓存版本号：发布改动静态文件时 bump，并与 index.html 中 styles.css/app.js 的 ?v= 保持一致
  const ASSET_VERSION = "20261209-2";

  const form = document.getElementById("extract-form");
  const urlInput = document.getElementById("url-input");
  const extractBtn = document.getElementById("extract-btn");
  const resultEl = document.getElementById("empty-state").parentElement;
  const modal = document.getElementById("player-modal");
  const playerSlot = document.getElementById("player-slot");
  const playerTitle = document.getElementById("player-title");
  const playerArtist = document.getElementById("player-artist");

  /* ---------- 工具 ---------- */

  function escapeHtml(text) {
    return String(text ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch]));
  }

  function downloadProxyUrl(item) {
    const filename = `${item.title}.${item.format || "media"}`;
    return `/api/download?url=${encodeURIComponent(item.download_url)}&filename=${encodeURIComponent(filename)}`;
  }

  /* ---------- 状态渲染 ---------- */

  function renderSkeleton() {
    resultEl.innerHTML = `
      <div class="skeleton-card">
        <div class="skeleton skeleton--cover"></div>
        <div class="skeleton--lines">
          <div class="skeleton skeleton--line"></div>
          <div class="skeleton skeleton--line short"></div>
        </div>
      </div>`;
  }

  function renderError(message) {
    resultEl.innerHTML = `
      <div class="state state--error">
        <p class="state__title">提取失败</p>
        <p class="state__desc">${escapeHtml(message)}</p>
      </div>`;
  }

  function renderEmpty() {
    resultEl.innerHTML = `
      <div class="state">
        <svg class="state__illu" viewBox="0 0 120 90" width="120" height="90" aria-hidden="true">
          <rect x="18" y="14" width="84" height="62" rx="10" fill="none" stroke="var(--line)" stroke-width="2"/>
          <path d="M42 50l10-12 8 9 7-7 12 14" fill="none" stroke="var(--accent-soft)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="40" cy="34" r="4" fill="var(--accent)"/>
        </svg>
        <p class="state__title">还没有提取内容</p>
        <p class="state__desc">粘贴一条聆听音乐的分享链接，文件元数据会展示在这里</p>
      </div>`;
  }

  function typeBadge(item) {
    return item.media_type === "video" ? "视频" : "音频";
  }

  function renderItems(data) {
    if (!data.items || data.items.length === 0) {
      renderError("没有在该链接中找到可下载的媒体文件");
      return;
    }

    const cards = data.items.map((item, index) => {
      const metaChips = [
        item.format ? `<span class="meta-chip meta-chip--accent">${escapeHtml(item.format.toUpperCase())}</span>` : "",
        item.size_text ? `<span class="meta-chip">${escapeHtml(item.size_text)}</span>` : "",
        item.mime_type ? `<span class="meta-chip">${escapeHtml(item.mime_type)}</span>` : "",
        item.extra && item.extra.play_count != null
          ? `<span class="meta-chip">播放 ${item.extra.play_count.toLocaleString()}</span>`
          : "",
      ].join("");

      const cover = item.cover
        ? `<img class="media-card__cover" src="${escapeHtml(item.cover)}" alt="${escapeHtml(item.title)} 封面" loading="lazy">`
        : `<div class="media-card__cover"></div>`;

      const downloadDisabled = item.download_allowed ? "" : "disabled";
      const downloadHint = item.download_allowed ? "" : "源站不允许下载";

      return `
        <article class="media-card">
          <div class="media-card__cover-wrap">
            ${cover}
            <span class="media-card__type">${typeBadge(item)}</span>
          </div>
          <div class="media-card__main">
            <h3 class="media-card__title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h3>
            <p class="media-card__artist">${escapeHtml(item.artist)}</p>
            <div class="meta-row">${metaChips}</div>
          </div>
          <div class="media-card__actions">
            <button class="btn btn--ghost" data-action="play" data-id="${escapeHtml(item.id)}">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>
              播放
            </button>
            <button class="btn btn--ghost" data-action="download" data-id="${escapeHtml(item.id)}" ${downloadDisabled} title="${downloadHint}">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 2v8.2L4.6 6.8 3.5 7.9 8 12.4l4.5-4.5-1.1-1.1L9 10.2V2zM3 13.5h10v1.5H3z"/></svg>
              下载
            </button>
            ${item.media_type === "video" ? "" : `
            <button class="btn btn--ghost" data-action="loudness" data-id="${escapeHtml(item.id)}">
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <path fill="currentColor" d="M3 6.2v3.6h2L8.5 12.6V3.4L5 6.2H3z"/>
                <path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M9.8 6.7a1.9 1.9 0 0 1 0 2.6"/>
                <path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M11 5.4a3.6 3.6 0 0 1 0 5.2"/>
              </svg>
              调响度
            </button>`}
          </div>
        </article>`;
    }).join("");

    resultEl.innerHTML = `<div class="media-list">${cards}</div>`;

    // 后处理：CSSOM 赋值与事件绑定（符合严格 CSP，不使用内联 style/事件属性）
    resultEl.querySelectorAll(".media-card").forEach((card, index) => {
      card.style.animationDelay = `${index * 70}ms`;
    });
    resultEl.querySelectorAll("img.media-card__cover").forEach((img) => {
      img.addEventListener(
        "error",
        () => {
          const fallback = document.createElement("div");
          fallback.className = "media-card__cover";
          img.replaceWith(fallback);
        },
        { once: true }
      );
    });
  }

  /* ---------- 提取请求 ---------- */

  async function extract(url) {
    extractBtn.disabled = true;
    extractBtn.classList.add("is-loading");
    renderSkeleton();

    try {
      const resp = await fetch(`/api/extract?url=${encodeURIComponent(url)}`);
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        renderError(data.error || "请求失败，请稍后重试");
        return;
      }
      renderItems(data);
      window.__lastItems = data.items;
      // 服务端下载代理开关：关闭时改为浏览器直连源站，节省服务器流量
      window.__downloadProxied = data.download_proxied !== false;
    } catch (err) {
      renderError(`网络异常：${err.message}`);
    } finally {
      extractBtn.disabled = false;
      extractBtn.classList.remove("is-loading");
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = urlInput.value.trim();
    if (url) extract(url);
  });

  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      urlInput.value = chip.dataset.example;
      urlInput.focus();
    });
  });

  /* ---------- 播放与下载（事件委托） ---------- */

  resultEl.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-action]");
    if (!btn || btn.disabled) return;

    const item = (window.__lastItems || []).find((it) => it.id === btn.dataset.id);
    if (!item) return;

    if (btn.dataset.action === "play") {
      openPlayer(item);
    } else if (btn.dataset.action === "download") {
      handleDownload(item, btn);
    } else if (btn.dataset.action === "loudness") {
      openLoudnessFromItem(item, btn);
    }
  });

  async function handleDownload(item, btn) {
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "下载中…";
    try {
      if (window.__downloadProxied) {
        // 模式一：服务端流式代理，文件名由 Content-Disposition 保证
        window.location.href = downloadProxyUrl(item);
      } else {
        // 模式二：直连源站拉取为 blob 再保存（源站 CORS 开放），服务器零流量
        const resp = await fetch(item.download_url);
        if (!resp.ok) throw new Error(`源站响应异常（HTTP ${resp.status}）`);
        const blob = await resp.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = `${item.title}.${item.format || "media"}`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(objectUrl);
      }
    } catch (err) {
      window.alert(`下载失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }

  function openPlayer(item) {
    playerTitle.textContent = item.title;
    playerArtist.textContent = item.artist;

    if (item.media_type === "video") {
      playerSlot.innerHTML = `
        <video src="${escapeHtml(item.download_url)}" poster="${escapeHtml(item.cover || "")}"
               controls autoplay playsinline></video>`;
    } else {
      playerSlot.innerHTML = `
        <div class="modal__player-audio">
          ${item.cover ? `<img src="${escapeHtml(item.cover)}" alt="">` : ""}
        </div>
        <audio class="modal__audio" src="${escapeHtml(item.download_url)}" controls autoplay></audio>`;
      const audio = playerSlot.querySelector("audio");
      const wrap = playerSlot.querySelector(".modal__player-audio");
      audio.addEventListener("pause", () => wrap.classList.add("is-paused"));
      audio.addEventListener("play", () => wrap.classList.remove("is-paused"));
    }

    modal.hidden = false;
    modal.querySelector(".modal__close").focus();
  }

  function closePlayer() {
    modal.hidden = true;
    playerSlot.innerHTML = ""; // 停止播放并释放资源
    extractBtn.focus();
  }

  modal.addEventListener("click", (event) => {
    if (event.target.closest("[data-close]")) closePlayer();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) closePlayer();
  });

  /* ---------- 响度调节（按需加载音频模块） ---------- */

  const loudModal = document.getElementById("loudness-modal");
  const loudStatus = document.getElementById("loud-status");
  const loudBody = document.getElementById("loud-body");
  const loudArtist = document.getElementById("loud-artist");
  const loudOrig = document.getElementById("loud-orig");
  const loudPeak = document.getElementById("loud-peak");
  const loudTarget = document.getElementById("loud-target");
  const loudGain = document.getElementById("loud-gain");
  const loudGainVal = document.getElementById("loud-gain-val");
  const loudWarn = document.getElementById("loud-warn");
  const loudOriginalBtn = document.getElementById("loud-preview-original");
  const loudPreviewBtn = document.getElementById("loud-preview");
  const loudExportBtn = document.getElementById("loud-export");
  const loudSliderWrap = document.getElementById("loud-slider-wrap");
  const uploadBtn = document.getElementById("upload-audio-btn");
  const fileInput = document.getElementById("audio-file-input");

  let loudCtx = null;       // { item, processing, encoder, buffer, analysis, mode, plan, processed, previewHandle, previewBtn }
  let loudReqSeq = 0;       // 打开请求代际计数：关闭或再次打开时自增，使在飞的旧异步链 token 失效
  let loudAbort = null;     // 当前响度会话的 fetch 控制器；关闭/被新会话取代时 abort 在飞请求
  let loudTriggerBtn = null; // 记录本次打开弹窗的来源按钮，关闭时归还焦点

  function fmtDb(v) {
    return Number.isFinite(v) ? `${v.toFixed(1)} dB` : "—";
  }

  function safeLoudName(title) {
    return `${String(title).replace(/[\\/:*?"<>|]/g, "_")}_loud.mp3`;
  }

  function resetSegmentToAuto() {
    loudModal.querySelectorAll(".loud-seg__btn").forEach((b) => {
      b.classList.remove("is-active");
      b.setAttribute("aria-pressed", "false");
    });
    const autoBtn = loudModal.querySelector('.loud-seg__btn[data-mode="auto"]');
    autoBtn.classList.add("is-active");
    autoBtn.setAttribute("aria-pressed", "true");
  }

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
    loudCtx = { item, processing, encoder, buffer, analysis, mode: "auto", plan: null, processed: null, previewHandle: null, previewBtn: null };
    loudArtist.textContent = item.artist || "";
    loudOrig.textContent = `${analysis.estLufs.toFixed(1)} LUFS*`;
    loudPeak.textContent = fmtDb(analysis.peakDbfs);
    loudStatus.hidden = true;
    loudBody.hidden = false;
    loudGain.value = "0";
    loudGainVal.textContent = "0 dB";
    loudWarn.hidden = true;
    resetSegmentToAuto();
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
    const item = { title: file.name.replace(/\.[^.]+$/, "") || file.name, artist: "本地文件" };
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

  function refreshPlan() {
    if (!loudCtx) return;
    const { processing, analysis, mode } = loudCtx;
    if (mode === "auto") {
      loudCtx.plan = processing.planAuto(analysis);
      loudSliderWrap.hidden = true;
      loudTarget.textContent = `目标 -14 / 增益 ${loudCtx.plan.gainDb.toFixed(1)} dB`;
    } else {
      loudCtx.plan = processing.planManual(analysis, Number(loudGain.value));
      loudSliderWrap.hidden = false;
      loudGainVal.textContent = `${Number(loudGain.value).toFixed(1)} dB`;
      loudTarget.textContent = `增益 ${loudCtx.plan.gainDb.toFixed(1)} dB`;
    }
    // 方案一变，旧的限幅处理结果即失效，试听/导出时按需重算
    loudCtx.processed = null;
    // 定性预估：目标增益后峰值必然越过 ceiling，则限幅器一定会介入
    if (loudCtx.plan.gainLinear * analysis.peakLinear > processing.PEAK_LIMIT) {
      loudWarn.hidden = false;
      loudWarn.textContent = "该音频峰值贴顶，超出部分将由限幅器自动压制以防爆音";
    } else {
      loudWarn.hidden = true;
    }
  }

  loudModal.querySelectorAll(".loud-seg__btn").forEach((segBtn) => {
    segBtn.addEventListener("click", () => {
      loudModal.querySelectorAll(".loud-seg__btn").forEach((b) => {
        b.classList.remove("is-active");
        /* 【增强点 B：同步 aria-pressed，保证屏幕阅读器选中态与视觉 is-active 一致】 */
        b.setAttribute("aria-pressed", "false");
      });
      segBtn.classList.add("is-active");
      segBtn.setAttribute("aria-pressed", "true");
      loudCtx.mode = segBtn.dataset.mode;
      stopPreview();
      refreshPlan();
    });
  });

  loudGain.addEventListener("input", () => {
    stopPreview();
    refreshPlan();
  });

  // 两个试听按钮各自的默认/播放中文案：播放中按钮提示可再次点击停止
  function defaultPreviewLabel(btn) {
    return btn === loudOriginalBtn ? "原音试听" : "效果试听";
  }
  function playingPreviewLabel(btn) {
    return btn === loudOriginalBtn ? "停止原音" : "停止效果";
  }

  // 互斥单实例：停止当前在播源并复位其按钮文案
  function stopPreview() {
    if (loudCtx && loudCtx.previewHandle) {
      loudCtx.previewHandle.stop();
      loudCtx.previewHandle = null;
      const btn = loudCtx.previewBtn;
      if (btn) btn.textContent = defaultPreviewLabel(btn);
      loudCtx.previewBtn = null;
    }
  }

  // 按当前方案惰性计算限幅结果并缓存；模式/滑杆变化会在 refreshPlan 中清空缓存
  function computeIfNeeded(ctx) {
    if (!ctx.processed) {
      ctx.processed = ctx.processing.processBuffer(ctx.buffer, ctx.plan.gainLinear);
    }
    return ctx.processed;
  }

  // 低于该削减量时 toFixed(1) 只会显示 0.0 且人耳不可闻，仅作「是否升级为量化提示」的显示死区，
  // 不代表限幅器未触发；落在该死区时保留 refreshPlan 的定性提示语义，不在此刷新文案
  const MIN_REPORTABLE_REDUCTION_DB = 0.1;

  // 处理后用真实削减量把定性提示升级为量化提示；未触发则隐藏
  function reflectLimiterWarning(processed) {
    if (processed && processed.maxReductionDb > MIN_REPORTABLE_REDUCTION_DB) {
      loudWarn.hidden = false;
      loudWarn.textContent = `限幅器已介入，峰值增益削减 ${processed.maxReductionDb.toFixed(1)} dB 以防爆音`;
    } else {
      loudWarn.hidden = true;
    }
  }

  // 通用试听状态机：同一按钮再点=停止；A 在播时点 B=先停 A 再播 B（互斥，绝不叠加）。
  // resolveBuffer 决定播放源——原音按钮给未增益 buffer，效果按钮给限幅处理后 buffer（WYSIWYG）。
  async function togglePreview(btn, resolveBuffer) {
    if (!loudCtx) return;
    if (loudCtx.previewHandle && loudCtx.previewBtn === btn) {
      stopPreview();
      return;
    }
    stopPreview();
    const token = loudReqSeq;
    try {
      const buffer = await resolveBuffer(loudCtx);
      const handle = await loudCtx.processing.previewBuffer(
        buffer,
        // 自然播完与手动 stop() 都会触发 onended：仅当它仍是当前 handle 时才复位
        () => {
          if (loudCtx && loudCtx.previewHandle === handle) {
            loudCtx.previewHandle = null;
            btn.textContent = defaultPreviewLabel(btn);
            loudCtx.previewBtn = null;
          }
        }
      );
      // await 期间弹窗可能被关闭或会话被取代：停掉无人接管的播放源并放弃登记
      if (token !== loudReqSeq || !loudCtx || loudCtx.previewHandle) {
        handle.stop();
        return;
      }
      loudCtx.previewHandle = handle;
      loudCtx.previewBtn = btn;
      btn.textContent = playingPreviewLabel(btn);
    } catch (err) {
      if (token === loudReqSeq) window.alert(`试听启动失败：${err.message}`);
    }
  }

  // 原音试听：直接播放解码后的原始 AudioBuffer，不经增益/限幅
  loudOriginalBtn.addEventListener("click", () => {
    togglePreview(loudOriginalBtn, (ctx) => ctx.buffer);
  });

  // 效果试听：播放按当前方案限幅处理后的 buffer，与导出 MP3 同一份结果
  loudPreviewBtn.addEventListener("click", () => {
    togglePreview(loudPreviewBtn, (ctx) => {
      const processed = computeIfNeeded(ctx);
      reflectLimiterWarning(processed);
      return processed.buffer;
    });
  });

  loudExportBtn.addEventListener("click", async () => {
    // 入口固化局部上下文：encodeMp3 的 await 期间即使弹窗被关闭、loudCtx 被置 null，
    // 本回调仍持有有效引用，不会抛 TypeError，且 ObjectURL 能正常 revoke
    const ctx = loudCtx;
    if (!ctx) return;
    if (ctx.buffer.duration > 900 && !window.confirm("该音频较长，浏览器编码可能占用较多内存与时间，确定继续吗？")) return;
    const label = loudExportBtn.querySelector(".btn__label");
    loudExportBtn.disabled = true;
    label.textContent = "编码中…";
    try {
      stopPreview();
      const processed = computeIfNeeded(ctx);
      reflectLimiterWarning(processed);
      const blob = await ctx.encoder.encodeMp3(processed.buffer);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = safeLoudName(ctx.item.title);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      window.alert(`导出失败：${err.message}`);
    } finally {
      loudExportBtn.disabled = false;
      label.textContent = "导出 MP3";
    }
  });

  uploadBtn.addEventListener("click", () => {
    fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = ""; // 立即清空，允许重复选择同一个文件
    if (!file) return;     // 用户在系统选择器取消：no-op
    openLoudnessFromFile(file, uploadBtn);
  });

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
      loudTriggerBtn.disabled = false;
      loudTriggerBtn.focus();
    } else {
      extractBtn.focus();
    }
    loudTriggerBtn = null;
  }

  loudModal.addEventListener("click", (event) => {
    if (event.target.closest("[data-loud-close]")) closeLoudness();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !loudModal.hidden) closeLoudness();
  });
})();
