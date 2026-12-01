try {
  const savedTheme = localStorage.getItem("image-editor-theme") || "dark";
  const dark = savedTheme === "dark" || (savedTheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
} catch {
  document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function bootEditor() {
  const imagesPanel = document.querySelector("#imagesPanel"),
    imagesPanelToggle = document.querySelector("#toggleImages");
  let imagesCollapsed = false;
  try {
    imagesCollapsed = localStorage.getItem("image-editor-images-collapsed") === "true";
  } catch {}
  function setImagesCollapsed(collapsed) {
    imagesCollapsed = collapsed;
    imagesPanel.classList.toggle("is-collapsed", collapsed);
    const label = `${collapsed ? "Expand" : "Collapse"} images panel`;
    imagesPanelToggle.setAttribute("aria-expanded", String(!collapsed));
    imagesPanelToggle.setAttribute("aria-label", label);
    imagesPanelToggle.title = label;
    try {
      localStorage.setItem("image-editor-images-collapsed", String(collapsed));
    } catch {}
  }
  imagesPanelToggle.addEventListener("click", () => setImagesCollapsed(!imagesCollapsed));
  setImagesCollapsed(imagesCollapsed);
  // Two frames so the restored state paints before transitions are enabled.
  requestAnimationFrame(() => requestAnimationFrame(() => imagesPanel.classList.add("is-animated")));
  (() => {
    const $ = (s) => document.querySelector(s),
      canvas = $("#canvas"),
      ctx = canvas.getContext("2d"),
      stage = $("#stage"),
      overflowCanvas = $("#overflowCanvas"),
      overflowCtx = overflowCanvas.getContext("2d"),
      layersEl = $("#layers"),
      fileInput = $("#fileInput");
    let layers = [],
      selected = new Set(),
      activeId = null,
      topId = null,
      lock = true,
      drag = null,
      hand = true,
      idSeed = 0,
      recording = false,
      recordedSteps = [],
      templates = [],
      selectedTemplateId = "",
      undoStack = [],
      redoStack = [],
      transforming = false;
    try {
      templates = JSON.parse(localStorage.getItem("image-editor-templates") || "[]");
      if (!Array.isArray(templates)) templates = [];
    } catch {
      templates = [];
    }
    const themeQuery = matchMedia("(prefers-color-scheme: dark)"),
      themeToggle = document.querySelector(".theme-toggle");
    let themeMode = "dark";
    try {
      themeMode = localStorage.getItem("image-editor-theme") || "dark";
    } catch {}
    if (!["system", "light", "dark"].includes(themeMode)) themeMode = "system";
    themeToggle.innerHTML = '<button class="button icon-only" id="themeModeToggle" type="button" aria-label="Cycle color theme"></button>';
    const themeButton = $("#themeModeToggle"),
      themeIcons = {
        light: '<span class="material-symbols outlined" aria-hidden="true">light_mode</span>',
        system: '<span class="material-symbols outlined" aria-hidden="true">desktop_windows</span>',
        dark: '<span class="material-symbols outlined" aria-hidden="true">dark_mode</span>',
      };
    function applyTheme() {
      const dark = themeMode === "dark" || (themeMode === "system" && themeQuery.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      document.querySelector('meta[name="theme-color"]').content = dark ? "#1a1a1a" : "#eeede9";
      themeButton.innerHTML = themeIcons[themeMode];
      themeButton.title = `Theme: ${themeMode}. Click to switch to ${themeMode === "system" ? "light" : themeMode === "light" ? "dark" : "system"}.`;
      themeButton.setAttribute("aria-label", themeButton.title);
    }
    themeButton.addEventListener("click", () => {
      themeMode = themeMode === "system" ? "light" : themeMode === "light" ? "dark" : "system";
      try {
        localStorage.setItem("image-editor-theme", themeMode);
      } catch {}
      applyTheme();
    });
    if (themeQuery.addEventListener)
      themeQuery.addEventListener("change", () => {
        if (themeMode === "system") applyTheme();
      });
    else
      themeQuery.addListener(() => {
        if (themeMode === "system") applyTheme();
      });
    applyTheme();
    function say(message, tone) {
      const el = $("#status"),
        kind = tone === "warn" || tone === "error" ? tone : "success",
        icons = { success: "check", warn: "question_mark", error: "exclamation" };
      el.classList.remove("is-visible", "is-success", "is-warn", "is-error");
      void el.offsetWidth;
      el.replaceChildren();
      const icon = document.createElement("span");
      icon.className = "material-symbols outlined toast-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = icons[kind];
      const text = document.createElement("span");
      text.className = "toast-message";
      text.textContent = message;
      el.append(icon, text);
      el.classList.add("is-visible", "is-" + kind);
      clearTimeout(say.timer);
      say.timer = setTimeout(() => el.classList.remove("is-visible", "is-success", "is-warn", "is-error"), 2200);
    }
    function confirmDialog({ title, message, accent = "yes" }) {
      const dialog = $("#confirm"),
        yes = $("#confirmYes"),
        no = $("#confirmNo"),
        safe = accent === "yes" ? yes : no;
      $("#confirmTitle").textContent = title;
      $("#confirmMessage").textContent = message;
      yes.classList.toggle("primary", accent === "yes");
      no.classList.toggle("primary", accent === "no");
      $("#confirmActions").replaceChildren(accent === "yes" ? no : yes, accent === "yes" ? yes : no);
      return new Promise((resolve) => {
        const finish = () => {
          yes.onclick = null;
          no.onclick = null;
          resolve(dialog.returnValue === "yes");
        };
        dialog.addEventListener("close", finish, { once: true });
        yes.onclick = () => dialog.close("yes");
        no.onclick = () => dialog.close("no");
        dialog.showModal();
        safe.focus();
      });
    }
    function recordStep(step) {
      if (recording) recordedSteps.push(step);
    }
    function captureState() {
      return { width: canvas.width, height: canvas.height, layers: layers.map(({ thumb, ...layer }) => ({ ...layer })), selected: [...selected], activeId };
    }
    function updateHistoryButtons() {
      const undo = $("#undoBtn"),
        redo = $("#redoBtn");
      if (undo) undo.disabled = !undoStack.length;
      if (redo) redo.disabled = !redoStack.length;
    }
    function pushHistory(state = captureState()) {
      undoStack.push(state);
      if (undoStack.length > 60) undoStack.shift();
      redoStack = [];
      updateHistoryButtons();
    }
    function restoreState(state) {
      canvas.width = state.width;
      canvas.height = state.height;
      layers = state.layers.map((layer) => ({ ...layer }));
      selected = new Set(state.selected);
      activeId = state.activeId;
      topId = null;
      const restored = layers.find((layer) => layer.id === activeId);
      if (restored && restored.visible !== false && selected.has(restored.id)) topId = restored.id;
      drawList();
      render();
      updateHistoryButtons();
    }
    $("#clearBtn").onclick = async () => {
      if (!layers.length && canvas.width === 500 && canvas.height === 500) return;
      const ok = await confirmDialog({
        title: "Remove all images?",
        message: "This removes every image and resets the canvas to its initial size.",
        accent: "no",
      });
      if (!ok) return;
      pushHistory();
      layers = [];
      selected.clear();
      activeId = null;
      topId = null;
      canvas.width = 500;
      canvas.height = 500;
      drawList();
      render();
    };
    $("#undoBtn").onclick = () => {
      if (!undoStack.length) return;
      redoStack.push(captureState());
      restoreState(undoStack.pop());
    };
    $("#redoBtn").onclick = () => {
      if (!redoStack.length) return;
      undoStack.push(captureState());
      restoreState(redoStack.pop());
    };
    updateHistoryButtons();
    function stack() {
      // The first card in the images list is the topmost layer on the canvas.
      return [...layers].reverse();
    }
    function fitCanvas() {
      const stageEl = $("#stage"),
        inner = stageEl.querySelector(".canvas-frame"),
        cs = getComputedStyle(stageEl);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight),
        padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const availW = stageEl.clientWidth - padX,
        availH = stageEl.clientHeight - padY;
      if (availW < 8 || availH < 8) return;
      const scale = Math.min(1, availW / canvas.width, availH / canvas.height);
      inner.style.width = canvas.width * scale + "px";
      inner.style.height = canvas.height * scale + "px";
      drawOverflow();
    }
    function drawOverflow() {
      const ratio = devicePixelRatio || 1,
        w = Math.round(stage.clientWidth * ratio),
        h = Math.round(stage.clientHeight * ratio);
      if (overflowCanvas.width !== w || overflowCanvas.height !== h) {
        overflowCanvas.width = w;
        overflowCanvas.height = h;
      }
      overflowCtx.setTransform(1, 0, 0, 1, 0, 0);
      overflowCtx.clearRect(0, 0, w, h);
      const stageRect = stage.getBoundingClientRect(),
        rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const scale = rect.width / canvas.width;
      overflowCtx.setTransform(ratio * scale, 0, 0, ratio * scale, (rect.left - stageRect.left) * ratio, (rect.top - stageRect.top) * ratio);
      for (const l of stack()) {
        if (l.visible === false) continue;
        overflowCtx.globalAlpha = (l.opacity ?? 1) * 0.6;
        overflowCtx.drawImage(l.img, l.sx, l.sy, l.sw, l.sh, l.x, l.y, l.w, l.h);
      }
      overflowCtx.globalAlpha = 1;
      overflowCtx.setTransform(1, 0, 0, 1, 0, 0);
      overflowCtx.globalCompositeOperation = "source-atop";
      overflowCtx.fillStyle = "rgb(0 0 0 / 0.6)";
      overflowCtx.fillRect(0, 0, w, h);
      overflowCtx.globalCompositeOperation = "source-over";
    }
    function render(options = {}) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const l of layers) if (l.sizeEl) l.sizeEl.textContent = `${l.w} × ${l.h} px`;
      for (const l of stack()) {
        if (l.visible === false) continue;
        ctx.save();
        ctx.globalAlpha = l.opacity ?? 1;
        ctx.drawImage(l.img, l.sx, l.sy, l.sw, l.sh, l.x, l.y, l.w, l.h);
        ctx.restore();
      }
      $("#empty").style.display = layers.length ? "none" : "flex";
      $("#count").textContent = layers.length;
      $("#clearBtn").disabled = !layers.length && canvas.width === 500 && canvas.height === 500;
      $("#canvasW").value = canvas.width;
      $("#canvasH").value = canvas.height;
      syncRatioPresets();
      if (canvas.dataset.fitW !== String(canvas.width) || canvas.dataset.fitH !== String(canvas.height)) {
        canvas.dataset.fitW = String(canvas.width);
        canvas.dataset.fitH = String(canvas.height);
        fitCanvas();
      } else drawOverflow();
      if (options.skipThumbs) return;
      for (const l of layers) {
        const c = l.thumb;
        if (c) {
          const b = c.getContext("2d");
          c.width = 112;
          c.height = 68;
          b.clearRect(0, 0, c.width, c.height);
          const ratio = Math.min(108 / l.w, 64 / l.h);
          b.drawImage(l.img, l.sx, l.sy, l.sw, l.sh, (108 - l.w * ratio) / 2, (64 - l.h * ratio) / 2, l.w * ratio, l.h * ratio);
        }
      }
    }
    function syncSelectAll() {
      const button = $("#selectAll");
      if (!button) return;
      const all = layers.length > 0 && layers.every((l) => selected.has(l.id));
      const label = all ? "Select none" : "Select all";
      button.disabled = !layers.length;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(all));
      const icon = button.querySelector(".material-symbols");
      if (icon) icon.textContent = all ? "deselect" : "select_all";
    }
    function drawList() {
      layersEl.innerHTML = "";
      syncSelectAll();
      if (!layers.length) {
        layersEl.innerHTML = '<li class="image-list-empty">Pasted and added images will appear here.</li>';
        if (layoutOverlay && !layoutOverlay.hidden) useHandTool();
        return;
      }
      for (const l of layers) {
        const card = document.createElement("li");
        const hidden = l.visible === false;
        card.className = "image-card" + (selected.has(l.id) ? " is-selected" : "") + (hidden ? " is-hidden" : "");
        card.dataset.id = String(l.id);
        card.innerHTML = `<div class="image-card-thumb"><canvas width="112" height="68"></canvas></div><div class="image-card-info"><p class="image-card-name" title="${escapeHtml(l.name)}">${escapeHtml(l.name)}</p><p class="image-card-size"></p></div><button class="image-card-visibility" type="button" aria-pressed="${hidden ? "false" : "true"}" title="${hidden ? "Show on canvas" : "Hide on canvas"}"><span class="material-symbols outlined" aria-hidden="true">${hidden ? "visibility_off" : "visibility"}</span></button><button class="image-card-remove" type="button" title="Remove image" aria-label="Remove image"><span class="material-symbols outlined" aria-hidden="true">close</span></button>`;
        l.thumb = card.querySelector("canvas");
        l.sizeEl = card.querySelector(".image-card-size");
        l.sizeEl.textContent = `${l.w} × ${l.h} px`;
        card.addEventListener("click", () => {
          if (selected.has(l.id)) {
            if (selected.size > 1) selected.delete(l.id);
          } else selected.add(l.id);
          if (!selected.size) selected.add(l.id);
          if (selected.has(l.id)) {
            activeId = l.id;
            if (l.visible !== false) topId = l.id;
          } else activeId = [...selected].at(-1) ?? null;
          drawList();
        });
        card.title = "Tap to select. Tap again to remove it. Hold and drag to reorder.";
        card.querySelector(".image-card-visibility").addEventListener("click", (e) => {
          e.stopPropagation();
          pushHistory();
          l.visible = l.visible === false;
          if (l.visible !== false && l.id === activeId && selected.has(l.id)) topId = l.id;
          drawList();
          render();
        });
        card.querySelector(".image-card-remove").addEventListener("click", async (e) => {
          e.stopPropagation();
          if ($("#confirm").open) return;
          const ok = await confirmDialog({
            title: "Remove this image?",
            message: `This removes “${l.name}”.`,
            accent: "no",
          });
          if (!ok || !layers.includes(l)) return;
          pushHistory();
          layers = layers.filter((x) => x.id !== l.id);
          selected.delete(l.id);
          if (activeId === l.id) activeId = layers.at(-1)?.id ?? null;
          if (topId === l.id) topId = null;
          drawList();
          render();
        });
        layersEl.append(card);
      }
      render();
    }
    function escapeHtml(s) {
      return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    }
    function addImage(img, name = "image", skipHistory = false) {
      if (!skipHistory) pushHistory();
      const w = img.naturalWidth,
        h = img.naturalHeight;
      const l = {
        id: ++idSeed,
        img,
        name,
        sx: 0,
        sy: 0,
        sw: img.naturalWidth,
        sh: img.naturalHeight,
        w,
        h,
        x: Math.round((canvas.width - w) / 2),
        y: Math.round((canvas.height - h) / 2),
      };
      layers.push(l);
      selected.clear();
      selected.add(l.id);
      activeId = l.id;
      topId = l.id;
      drawList();
      render();
    }
    // Decode one file at a time so a multi-file pick, drop, or paste keeps that order in the images list.
    let loadChain = Promise.resolve();
    function decodeFile(file) {
      const url = URL.createObjectURL(file);
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(url);
          resolve(img);
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          say("Could not open that image.", "error");
          resolve(null);
        };
        img.src = url;
      });
    }
    function loadFiles(list) {
      const files = [...list].filter((file) => file.type.startsWith("image/"));
      if (!files.length) return;
      loadChain = loadChain.then(async () => {
        const added = [];
        for (const file of files) {
          const img = await decodeFile(file);
          if (!img) continue;
          addImage(img, file.name);
          added.push(layers.at(-1).id);
        }
        if (added.length < 2) return;
        selected = new Set(added);
        const last = layers.find((layer) => layer.id === added.at(-1));
        activeId = last.id;
        topId = last.visible === false ? null : last.id;
        drawList();
        render();
      });
    }
    function open() {
      fileInput.click();
    }
    $("#openBtn").onclick = open;
    $("#emptyOpen").onclick = open;
    fileInput.onchange = () => {
      loadFiles(fileInput.files);
      fileInput.value = "";
    };
    document.addEventListener("paste", (event) => {
      const files = [...(event.clipboardData?.items ?? [])]
        .map((item) => (item.type.startsWith("image/") ? item.getAsFile() : null))
        .filter(Boolean);
      if (!files.length) return;
      event.preventDefault();
      loadFiles(files);
    });
    stage.addEventListener("dragover", (e) => {
      e.preventDefault();
    });
    stage.addEventListener("drop", (e) => {
      e.preventDefault();
      loadFiles(e.dataTransfer.files);
    });
    $("#handBtn").onclick = () => useHandTool();
    const setIcon = (selector, symbol, title, iconClass = "material-symbols outlined") => {
      const el = $(selector);
      el.innerHTML = `<span class="${iconClass}" aria-hidden="true">${symbol}</span>`;
      el.title = title;
      el.setAttribute("aria-label", title);
    };
    document.addEventListener("keydown", (e) => {
      const target = e.target;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      if (e.altKey) return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (mod) {
        if (key === "z" && e.shiftKey) {
          e.preventDefault();
          $("#redoBtn").click();
          return;
        }
        if (key === "z") {
          e.preventDefault();
          $("#undoBtn").click();
          return;
        }
        if (key === "y") {
          e.preventDefault();
          $("#redoBtn").click();
          return;
        }
        if (key === "c") {
          e.preventDefault();
          $("#copyBtn").click();
          return;
        }
        if (key === "o") {
          e.preventDefault();
          open();
          return;
        }
        return;
      }
      if (key === "h") {
        e.preventDefault();
        useHandTool();
      } else if (key === "c") {
        e.preventDefault();
        $("#cropAmount").focus();
        $("#cropAmount").select();
      } else if (key === "v") {
        e.preventDefault();
        selectTool("layout", true);
        usePlaceTool();
      } else if (key === "f") {
        e.preventDefault();
        $("#fitImageBtn").click();
      } else if (key === "1") {
        e.preventDefault();
        selectTool("frame", true);
      } else if (key === "2") {
        e.preventDefault();
        selectTool("layout", true);
      } else if (key === "3") {
        e.preventDefault();
        selectTool("transform", true);
      } else if (key === "4") {
        e.preventDefault();
        selectTool("automation", true);
      }
    });
    canvas.draggable = false;
    stage.style.cursor = "grab";
    canvas.addEventListener("dragstart", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    function canvasPoint(e) {
      const rect = canvas.getBoundingClientRect(),
        sx = rect.width ? canvas.width / rect.width : 1,
        sy = rect.height ? canvas.height / rect.height : 1;
      return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
    }
    function cropLayer(layer, edge, amount) {
      const x = Math.max(0, amount || 0);
      if (!x) return false;
      if (edge === "left") {
        const cut = Math.min(x, layer.w - 1),
          src = (cut * layer.sw) / layer.w;
        layer.sx += src;
        layer.sw -= src;
        layer.x += cut;
        layer.w -= cut;
      } else if (edge === "right") {
        const cut = Math.min(x, layer.w - 1);
        layer.sw -= (cut * layer.sw) / layer.w;
        layer.w -= cut;
      } else if (edge === "top") {
        const cut = Math.min(x, layer.h - 1),
          src = (cut * layer.sh) / layer.h;
        layer.sy += src;
        layer.sh -= src;
        layer.y += cut;
        layer.h -= cut;
      } else if (edge === "bottom") {
        const cut = Math.min(x, layer.h - 1);
        layer.sh -= (cut * layer.sh) / layer.h;
        layer.h -= cut;
      }
      return true;
    }
    function scaleLayer(layer, value, unit) {
      const factor = unit === "percent" ? value / 100 : value / layer.w,
        cx = layer.x + layer.w / 2,
        cy = layer.y + layer.h / 2;
      layer.w = Math.max(1, Math.round(layer.w * factor));
      layer.h = Math.max(1, Math.round(layer.h * factor));
      layer.x = Math.round(cx - layer.w / 2);
      layer.y = Math.round(cy - layer.h / 2);
    }
    function transformTargets() {
      const targets = layers.filter((l) => selected.has(l.id));
      if (!targets.length) {
        say("Choose an image first.", "warn");
        return null;
      }
      return targets;
    }
    let dragFrame = 0;
    function endDrag() {
      if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
      }
      if (!drag) return;
      const layer = layers.find((q) => q.id === drag.id);
      if (layer && drag.pending) {
        layer.x = drag.startLayerX + (drag.pending.x - drag.x);
        layer.y = drag.startLayerY + (drag.pending.y - drag.y);
      }
      if (layer && (Math.round(layer.x) !== Math.round(drag.startLayerX) || Math.round(layer.y) !== Math.round(drag.startLayerY))) {
        layer.x = Math.round(layer.x);
        layer.y = Math.round(layer.y);
        pushHistory(drag.beforeState);
        recordStep({ type: "move", dx: layer.x - drag.startLayerX, dy: layer.y - drag.startLayerY });
      }
      drag = null;
      stage.style.cursor = hand ? "grab" : "default";
      render();
    }
    stage.addEventListener(
      "pointerdown",
      (e) => {
        if (!hand || (layoutOverlay && !layoutOverlay.hidden) || e.target.closest(".layout-grid, .toolbar, .tool-dock, .resize-handle")) return;
        e.preventDefault();
        const p = canvasPoint(e);
        // Hit the topmost visible layer under the pointer (first card in the images list).
        const hit = [...stack()].reverse().find((l) => l.visible !== false && p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h);
        if (!hit) return;
        if (!selected.has(hit.id)) {
          selected = new Set([hit.id]);
          activeId = hit.id;
          topId = hit.id;
          drawList();
        } else {
          activeId = hit.id;
          if (hit.visible !== false) topId = hit.id;
        }
        drag = {
          id: hit.id,
          x: p.x,
          y: p.y,
          startLayerX: hit.x,
          startLayerY: hit.y,
          beforeState: captureState(),
          pointerId: e.pointerId,
        };
        try {
          stage.setPointerCapture(e.pointerId);
        } catch {}
        stage.style.cursor = "grabbing";
      },
      { passive: false },
    );
    stage.addEventListener(
      "pointermove",
      (e) => {
        if (!drag || e.pointerId !== drag.pointerId) return;
        e.preventDefault();
        drag.pending = canvasPoint(e);
        if (dragFrame) return;
        dragFrame = requestAnimationFrame(() => {
          dragFrame = 0;
          if (!drag?.pending) return;
          const layer = layers.find((q) => q.id === drag.id);
          if (!layer) return;
          layer.x = drag.startLayerX + (drag.pending.x - drag.x);
          layer.y = drag.startLayerY + (drag.pending.y - drag.y);
          render({ skipThumbs: true });
        });
      },
      { passive: false },
    );
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    document.querySelectorAll("[data-crop]").forEach(
      (b) =>
        (b.onclick = () => {
          const targets = transformTargets(),
            edge = b.dataset.crop,
            amount = Math.max(0, +$("#cropAmount").value || 0);
          if (!targets) return;
          if (!amount) return;
          pushHistory();
          for (const layer of targets) cropLayer(layer, edge, amount);
          recordStep({ type: "crop", edge, amount });
          render();
        }),
    );
    $("#scaleBtn").onclick = () => {
      const targets = transformTargets(),
        value = Math.max(1, +$("#scaleValue").value || 100),
        unit = $("#scalePixels").getAttribute("aria-pressed") === "true" ? "pixels" : "percent";
      if (!targets) return;
      pushHistory();
      for (const layer of targets) scaleLayer(layer, value, unit);
      recordStep({ type: "scale", value, unit });
      render();
    };
    $("#scalePercent").onclick = () => {
      $("#scalePercent").setAttribute("aria-pressed", "true");
      $("#scalePixels").setAttribute("aria-pressed", "false");
    };
    $("#scalePixels").onclick = () => {
      $("#scalePercent").setAttribute("aria-pressed", "false");
      $("#scalePixels").setAttribute("aria-pressed", "true");
    };
    function rasterize(layer, mode) {
      const sw = Math.max(1, Math.round(layer.sw)),
        sh = Math.max(1, Math.round(layer.sh)),
        src = document.createElement("canvas");
      src.width = sw;
      src.height = sh;
      const sctx = src.getContext("2d");
      sctx.imageSmoothingEnabled = false;
      sctx.drawImage(layer.img, layer.sx, layer.sy, layer.sw, layer.sh, 0, 0, sw, sh);
      const out = document.createElement("canvas"),
        swap = mode === "left" || mode === "right";
      out.width = swap ? sh : sw;
      out.height = swap ? sw : sh;
      const octx = out.getContext("2d");
      octx.imageSmoothingEnabled = false;
      if (mode === "right") {
        octx.translate(out.width, 0);
        octx.rotate(Math.PI / 2);
      } else if (mode === "left") {
        octx.translate(0, out.height);
        octx.rotate(-Math.PI / 2);
      } else if (mode === "flip-h") {
        octx.translate(out.width, 0);
        octx.scale(-1, 1);
      } else {
        octx.translate(0, out.height);
        octx.scale(1, -1);
      }
      octx.drawImage(src, 0, 0);
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("transform"));
        img.src = out.toDataURL("image/png");
      });
    }
    function applyBitmap(layer, img, swap) {
      const cx = layer.x + layer.w / 2,
        cy = layer.y + layer.h / 2;
      if (swap) [layer.w, layer.h] = [layer.h, layer.w];
      layer.img = img;
      layer.sx = 0;
      layer.sy = 0;
      layer.sw = img.naturalWidth;
      layer.sh = img.naturalHeight;
      layer.x = Math.round(cx - layer.w / 2);
      layer.y = Math.round(cy - layer.h / 2);
    }
    async function transformSelected(mode) {
      if (transforming) return;
      const targets = transformTargets();
      if (!targets) return;
      transforming = true;
      try {
        const bitmaps = await Promise.all(targets.map((layer) => rasterize(layer, mode)));
        const live = targets.map((layer, i) => [layer, bitmaps[i]]).filter(([layer]) => layers.includes(layer));
        if (!live.length) return;
        pushHistory();
        const swap = mode === "left" || mode === "right";
        for (const [layer, img] of live) applyBitmap(layer, img, swap);
        recordStep({ type: "transform", mode });
        render();
      } catch {
        say("Could not transform that image.", "error");
      } finally {
        transforming = false;
      }
    }
    $("#rotateLeftBtn").onclick = () => transformSelected("left");
    $("#rotateRightBtn").onclick = () => transformSelected("right");
    $("#flipHBtn").onclick = () => transformSelected("flip-h");
    $("#flipVBtn").onclick = () => transformSelected("flip-v");
    function setLock(value) {
      lock = value;
      setIcon("#lockBtn", lock ? "lock" : "lock_open_right", lock ? "Unlock aspect ratio" : "Lock aspect ratio");
    }
    $("#lockBtn").onclick = () => setLock(!lock);
    let resize = null,
      resizeFrame = 0;
    function applyResize() {
      resizeFrame = 0;
      if (!resize?.pending) return;
      const { corner, pending } = resize,
        west = corner.includes("w"),
        north = corner.includes("n"),
        dx = ((pending.x - resize.x) / resize.scale) * 2 * (west ? -1 : 1),
        dy = ((pending.y - resize.y) / resize.scale) * 2 * (north ? -1 : 1),
        w = Math.max(1, Math.round(resize.w + dx)),
        h = Math.max(1, Math.round(resize.h + dy));
      if (w === canvas.width && h === canvas.height) return;
      for (const [l, x, y] of resize.positions) {
        l.x = west ? x + (w - resize.w) : x;
        l.y = north ? y + (h - resize.h) : y;
      }
      canvas.width = w;
      canvas.height = h;
      render({ skipThumbs: true });
    }
    function endResize() {
      if (!resize) return;
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      applyResize();
      if (canvas.width !== resize.w || canvas.height !== resize.h) pushHistory(resize.beforeState);
      resize = null;
      render();
    }
    document.querySelectorAll(".resize-handle").forEach((handle) => {
      handle.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = canvas.getBoundingClientRect();
        resize = {
          corner: handle.dataset.corner,
          x: e.clientX,
          y: e.clientY,
          w: canvas.width,
          h: canvas.height,
          scale: rect.width / canvas.width || 1,
          positions: layers.map((l) => [l, l.x, l.y]),
          beforeState: captureState(),
        };
        setLock(false);
        try {
          handle.setPointerCapture(e.pointerId);
        } catch {}
      });
      handle.addEventListener("pointermove", (e) => {
        if (!resize) return;
        e.preventDefault();
        resize.pending = { x: e.clientX, y: e.clientY };
        if (!resizeFrame) resizeFrame = requestAnimationFrame(applyResize);
      });
      handle.addEventListener("pointerup", endResize);
      handle.addEventListener("pointercancel", endResize);
    });
    $("#canvasW").oninput = () => {
      if (lock) $("#canvasH").value = $("#canvasW").value;
    };
    $("#canvasH").oninput = () => {
      if (lock) $("#canvasW").value = $("#canvasH").value;
    };
    $("#resizeBtn").onclick = () => {
      const w = Math.max(1, +$("#canvasW").value || 1),
        h = Math.max(1, +$("#canvasH").value || 1);
      pushHistory();
      canvas.width = w;
      canvas.height = h;
      render();
    };
    function fitTargets() {
      const chosen = layers.filter((l) => selected.has(l.id)),
        visible = layers.filter((l) => l.visible !== false);
      return chosen.length ? chosen : visible.length ? visible : layers;
    }
    function fitCanvasToImages(use) {
      if (!use?.length) return false;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const l of use) {
        minX = Math.min(minX, l.x);
        minY = Math.min(minY, l.y);
        maxX = Math.max(maxX, l.x + l.w);
        maxY = Math.max(maxY, l.y + l.h);
      }
      const dx = Math.round(minX),
        dy = Math.round(minY);
      for (const l of layers) {
        l.x -= dx;
        l.y -= dy;
      }
      canvas.width = Math.max(1, Math.round(maxX - minX));
      canvas.height = Math.max(1, Math.round(maxY - minY));
      return true;
    }
    $("#fitImageBtn").onclick = () => {
      const use = fitTargets();
      if (!use.length) {
        say("Add an image first.", "warn");
        return;
      }
      pushHistory();
      fitCanvasToImages(use);
      recordStep({ type: "fit" });
      render();
    };
    function ratiosMatch(width, height, ratioW, ratioH) {
      if (width < 1 || height < 1 || ratioW < 1 || ratioH < 1) return false;
      return Math.abs(width * ratioH - height * ratioW) <= Math.max(ratioW, ratioH);
    }
    function knownRatio(width, height) {
      const known = [
        [1, 1, "1:1"],
        [4, 3, "4:3"],
        [3, 4, "3:4"],
        [16, 9, "16:9"],
        [9, 16, "9:16"],
      ];
      return known.find(([w, h]) => ratiosMatch(width, height, w, h)) || null;
    }
    function ratioLabel(width, height) {
      return knownRatio(width, height)?.[2] || "";
    }
    function syncRatioPresets() {
      const text = ratioLabel(canvas.width, canvas.height) || "Custom";
      const current = $("#ratioCurrent");
      if (current) current.textContent = text;
      const trigger = $("#ratioBtn");
      if (trigger) {
        const name = `Canvas ratio ${text}`;
        trigger.title = name;
        trigger.setAttribute("aria-label", name);
      }
      for (const button of document.querySelectorAll(".ratio-preset")) {
        const on = ratiosMatch(canvas.width, canvas.height, +button.dataset.ratioW, +button.dataset.ratioH);
        button.setAttribute("aria-checked", on ? "true" : "false");
      }
    }
    function canvasSizeForRatio(contentW, contentH, ratioW, ratioH) {
      const cw = Math.max(1, contentW),
        ch = Math.max(1, contentH);
      if (cw * ratioH >= ch * ratioW) {
        const h = Math.floor(ch);
        return { w: Math.max(1, Math.floor((h * ratioW) / ratioH)), h };
      }
      const w = Math.floor(cw);
      return { w, h: Math.max(1, Math.floor((w * ratioH) / ratioW)) };
    }
    function applyCanvasRatio(ratioW, ratioH) {
      const use = fitTargets();
      if (!use.length) {
        say("Add an image first.", "warn");
        syncRatioPresets();
        return;
      }
      if (!(ratioW > 0) || !(ratioH > 0)) return;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const l of use) {
        minX = Math.min(minX, l.x);
        minY = Math.min(minY, l.y);
        maxX = Math.max(maxX, l.x + l.w);
        maxY = Math.max(maxY, l.y + l.h);
      }
      const left = Math.floor(minX),
        top = Math.floor(minY),
        contentW = Math.max(1, Math.ceil(maxX) - left),
        contentH = Math.max(1, Math.ceil(maxY) - top),
        size = canvasSizeForRatio(contentW, contentH, ratioW, ratioH),
        padX = Math.floor((size.w - contentW) / 2),
        padY = Math.floor((size.h - contentH) / 2),
        shiftX = left - padX,
        shiftY = top - padY;
      if (canvas.width === size.w && canvas.height === size.h && shiftX === 0 && shiftY === 0) {
        syncRatioPresets();
        return;
      }
      pushHistory();
      for (const l of layers) {
        l.x -= shiftX;
        l.y -= shiftY;
      }
      canvas.width = size.w;
      canvas.height = size.h;
      render();
      const label = ratioLabel(size.w, size.h);
      say(label ? `Canvas ${size.w} × ${size.h} (${label})` : `Canvas ${size.w} × ${size.h}`);
    }
    document.querySelectorAll(".ratio-preset").forEach((button) => {
      button.addEventListener("click", () => applyCanvasRatio(+button.dataset.ratioW, +button.dataset.ratioH));
    });
    $("#invertRatioBtn").onclick = () => {
      const known = knownRatio(canvas.width, canvas.height);
      if (known) applyCanvasRatio(known[1], known[0]);
      else applyCanvasRatio(canvas.height, canvas.width);
    };
    function isPopoverOpen(popover) {
      if (!popover) return false;
      if (popover.classList.contains(":popover-open")) return true;
      try {
        return popover.matches(":popover-open");
      } catch {
        return false;
      }
    }
    function showPopoverFrom(popover, trigger) {
      try {
        popover.showPopover({ source: trigger });
      } catch {
        popover.showPopover();
      }
    }
    function placeAnchoredPopover(popover, trigger) {
      if (window.CSS?.supports?.("position-area", "block-end")) return;
      const gap = 6,
        margin = 8,
        triggerRect = trigger.getBoundingClientRect(),
        width = popover.offsetWidth,
        height = popover.offsetHeight;
      if (!width || !height) return;
      const vw = document.documentElement.clientWidth,
        vh = window.innerHeight;
      let top = triggerRect.bottom + gap;
      if (top + height > vh - margin && triggerRect.top - gap - height >= margin) top = triggerRect.top - gap - height;
      let left = triggerRect.left;
      if (left + width > vw - margin) left = triggerRect.right - width;
      popover.style.left = `${Math.round(Math.max(margin, Math.min(left, vw - width - margin)))}px`;
      popover.style.top = `${Math.round(Math.max(margin, Math.min(top, vh - height - margin)))}px`;
    }
    function menuItems(group) {
      return [...group.querySelectorAll("button")].filter((item) => item.closest("[focusgroup]") === group && !item.disabled && item.getAttribute("aria-disabled") !== "true");
    }
    function bindPopover(trigger, popover, onOpen) {
      if (!trigger || !popover || typeof popover.showPopover !== "function") return;
      const enterOnOpen = new WeakSet();
      let fromPointer = false,
        holdDismiss = 0;
      const focusTrigger = (visible) => {
        holdDismiss += 1;
        try {
          if (!visible && document.activeElement === trigger) trigger.blur();
          trigger.focus({ focusVisible: visible });
        } finally {
          holdDismiss -= 1;
        }
      };
      trigger.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        fromPointer = true;
        event.preventDefault();
      });
      trigger.addEventListener("click", (event) => {
        if (event.detail === 0 && !fromPointer) enterOnOpen.add(popover);
      });
      trigger.addEventListener("keydown", (event) => {
        if (!onOpen || event.key !== "ArrowDown" || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        if (!isPopoverOpen(popover)) {
          enterOnOpen.add(popover);
          trigger.click();
          return;
        }
        onOpen("first");
      });
      popover.addEventListener("toggle", (event) => {
        const open = event.newState ? event.newState === "open" : isPopoverOpen(popover);
        trigger.setAttribute("aria-expanded", open ? "true" : "false");
        if (!open) {
          enterOnOpen.delete(popover);
          fromPointer = false;
          return;
        }
        placeAnchoredPopover(popover, trigger);
        if (enterOnOpen.has(popover)) {
          enterOnOpen.delete(popover);
          onOpen?.("first");
        } else if (fromPointer) focusTrigger(false);
        fromPointer = false;
      });
      if (!("commandForElement" in HTMLButtonElement.prototype)) {
        trigger.addEventListener("click", (event) => {
          event.preventDefault();
          if (isPopoverOpen(popover)) {
            focusTrigger(event.detail === 0);
            popover.hidePopover();
            return;
          }
          if (event.detail === 0) enterOnOpen.add(popover);
          showPopoverFrom(popover, trigger);
        });
      }
      document.addEventListener("focusin", (event) => {
        if (holdDismiss || !isPopoverOpen(popover)) return;
        if (event.target === trigger || popover.contains(event.target)) return;
        popover.hidePopover();
      });
    }
    function prepareMenuItems(group) {
      if (!group || "focusGroup" in HTMLElement.prototype) return;
      group.setAttribute("role", "menu");
      for (const item of group.querySelectorAll("button")) {
        if (item.closest("[focusgroup]") !== group) continue;
        if (!item.getAttribute("role")) item.setAttribute("role", "menuitem");
        if (!item.disabled) item.tabIndex = -1;
      }
    }
    function bindToolMenu(trigger, menu) {
      const group = menu?.querySelector("[focusgroup]");
      if (!trigger || !menu || !group || menu.dataset.menuBound) return;
      menu.dataset.menuBound = "true";
      const focusItem = (which) => {
        const list = menuItems(group);
        (which === "last" ? list.at(-1) : list[0])?.focus();
      };
      bindPopover(trigger, menu, focusItem);
      group.addEventListener("pointermove", (event) => {
        const item = event.target.closest?.("button");
        if (!item || item.disabled || item.closest("[focusgroup]") !== group || document.activeElement === item) return;
        item.focus({ focusVisible: false });
      });
      group.addEventListener("keydown", (event) => {
        const list = menuItems(group);
        if (event.key === "Home" || event.key === "End") {
          event.preventDefault();
          (event.key === "Home" ? list[0] : list.at(-1))?.focus();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          trigger.focus();
          if (isPopoverOpen(menu)) menu.hidePopover();
        }
      });
      group.addEventListener("click", (event) => {
        const item = event.target.closest("button");
        if (!item || item.disabled || item.closest("[focusgroup]") !== group) return;
        const fromPointerClick = event.detail !== 0;
        window.setTimeout(() => {
          if (document.activeElement === item || menu.contains(document.activeElement)) trigger.focus({ focusVisible: !fromPointerClick });
          if (isPopoverOpen(menu)) menu.hidePopover();
        }, 300);
      });
      if (!("focusGroup" in HTMLElement.prototype)) {
        prepareMenuItems(group);
        group.addEventListener(
          "keydown",
          (event) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const list = menuItems(group),
              current = list.indexOf(document.activeElement);
            if (current < 0) return;
            const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + list.length) % list.length;
            event.preventDefault();
            event.stopImmediatePropagation();
            list[next].focus({ preventScroll: true });
          },
          true,
        );
      }
    }
    bindToolMenu($("#ratioBtn"), $("#ratioMenu"));
    bindToolMenu($("#templateBtn"), $("#templateMenu"));
    function placeOpenMenus() {
      for (const menu of document.querySelectorAll(".tool-menu")) {
        if (!isPopoverOpen(menu)) continue;
        const trigger = document.querySelector(`[commandfor="${menu.id}"]`);
        if (!trigger) continue;
        const bar = trigger.closest(".toolbar")?.getBoundingClientRect(),
          rect = trigger.getBoundingClientRect();
        if (bar && (rect.right < bar.left || rect.left > bar.right)) menu.hidePopover();
        else placeAnchoredPopover(menu, trigger);
      }
    }
    document.querySelector(".toolbar-scroller")?.addEventListener("scroll", placeOpenMenus, { passive: true });
    window.addEventListener("resize", placeOpenMenus);
    function bindScrollHints() {
      const bar = document.querySelector(".toolbar-scroller");
      if (!bar || CSS.supports("animation-timeline", "scroll()")) return;
      const start = document.createElement("span"),
        end = document.createElement("span");
      for (const sentinel of [start, end]) {
        sentinel.className = "toolbar-sentinel";
        sentinel.setAttribute("aria-hidden", "true");
      }
      bar.prepend(start);
      bar.append(end);
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) bar.classList.toggle(entry.target === start ? "more-start" : "more-end", !entry.isIntersecting);
        },
        { root: bar, rootMargin: "1px" },
      );
      observer.observe(start);
      observer.observe(end);
    }
    bindScrollHints();
    const layoutOverlay = $("#layoutOverlay");
    function setLayoutOverlay(open) {
      if (!layoutOverlay) return;
      layoutOverlay.hidden = !open;
      $("#layoutGridBtn")?.setAttribute("aria-pressed", String(open));
    }
    const toolbar = document.querySelector(".toolbar");
    const mobileTools = matchMedia("(max-width: 700px)");
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let paletteName = "frame";
    let paletteOpen = false;
    let paletteTimer = 0;
    function useHandTool() {
      endDrag();
      hand = true;
      setLayoutOverlay(false);
      $("#handBtn").setAttribute("aria-pressed", "true");
      stage.style.cursor = "grab";
    }
    function usePlaceTool() {
      if (!layers.length) {
        say("Add an image first.", "warn");
        return;
      }
      endDrag();
      hand = false;
      setLayoutOverlay(true);
      $("#handBtn").setAttribute("aria-pressed", "false");
      stage.style.cursor = "default";
    }
    let chromeAnim = 0;
    let chromeNow = { desktop: 0, mobile: 0 };
    let chromeReady = false;
    function placeMobileChrome() {
      const root = document.documentElement;
      const header = document.querySelector(".app-header");
      if (header) root.style.setProperty("--header-block", Math.round(header.getBoundingClientRect().height) + "px");
      toolbar.setAttribute("aria-orientation", mobileTools.matches ? "horizontal" : "vertical");
      const dock = document.querySelector(".tool-dock");
      let nextDesktop = 0;
      let nextMobile = 0;
      if (!mobileTools.matches) {
        root.style.removeProperty("--mobile-chrome");
        root.style.removeProperty("--desktop-chrome");
      } else {
        root.style.removeProperty("--desktop-chrome");
        // Layout viewport height stays stable under pinch-zoom; innerHeight can drift with visualViewport.
        const layoutH = document.documentElement.clientHeight || innerHeight;
        const dockTop = dock.getBoundingClientRect().top;
        const dockClear = Math.max(0, Math.min(layoutH, Math.round(layoutH - dockTop)));
        const open = paletteOpen && toolbar.querySelector(".tool-group.is-selected");
        // Closed dock: lift the images panel by one button so the dock does not sit on it.
        nextMobile = open ? dockClear + 20 + toolbar.offsetHeight : dockClear + 30;
      }
      const next = { desktop: nextDesktop, mobile: nextMobile };
      cancelAnimationFrame(chromeAnim);
      const from = { ...chromeNow };
      const duration = !chromeReady || reduceMotion.matches ? 0 : 160;
      const start = performance.now();
      const step = (now) => {
        const t = duration ? Math.min(1, (now - start) / duration) : 1;
        const ease = 1 - (1 - t) ** 3;
        chromeNow = {
          desktop: from.desktop + (next.desktop - from.desktop) * ease,
          mobile: from.mobile + (next.mobile - from.mobile) * ease,
        };
        root.style.setProperty("--desktop-chrome", chromeNow.desktop + "px");
        root.style.setProperty("--mobile-chrome", chromeNow.mobile + "px");
        fitCanvas();
        if (t < 1) chromeAnim = requestAnimationFrame(step);
      };
      chromeReady = true;
      chromeAnim = requestAnimationFrame(step);
    }
    function paintPalette(name, open) {
      for (const panel of document.querySelectorAll("[data-tool-panel]")) panel.classList.toggle("is-selected", open && panel.dataset.toolPanel === name);
      for (const dock of document.querySelectorAll("[data-dock]")) dock.setAttribute("aria-pressed", String(open && dock.dataset.dock === name));
      const ratioMenu = $("#ratioMenu");
      if (name !== "frame" && ratioMenu && isPopoverOpen(ratioMenu)) ratioMenu.hidePopover();
      if (open && name === "layout") useHandTool();
      else {
        if (layoutOverlay && !layoutOverlay.hidden) {
          hand = true;
          $("#handBtn").setAttribute("aria-pressed", "true");
          stage.style.cursor = "grab";
        }
        setLayoutOverlay(false);
      }
      placeMobileChrome();
    }
    function closePalette(motion) {
      window.clearTimeout(paletteTimer);
      toolbar.classList.add("is-dock-away");
      paletteOpen = false;
      placeMobileChrome();
      const finish = () => paintPalette(paletteName, false);
      if (motion) paletteTimer = window.setTimeout(finish, 160);
      else finish();
    }
    function selectTool(name, animate) {
      const motion = Boolean(animate) && !reduceMotion.matches;
      if (paletteOpen && name === paletteName) {
        closePalette(motion);
        return;
      }
      window.clearTimeout(paletteTimer);
      const show = () => {
        paletteName = name;
        paletteOpen = true;
        paintPalette(name, true);
        if (motion && toolbar.classList.contains("is-dock-away")) requestAnimationFrame(() => toolbar.classList.remove("is-dock-away"));
        else toolbar.classList.remove("is-dock-away");
      };
      if (!paletteOpen || !motion) {
        show();
        return;
      }
      toolbar.classList.add("is-dock-away");
      paletteTimer = window.setTimeout(show, 160);
    }
    for (const dock of document.querySelectorAll("[data-dock]")) {
      dock.addEventListener("click", () => selectTool(dock.dataset.dock, true));
    }
    mobileTools.addEventListener("change", () => {
      window.clearTimeout(paletteTimer);
      if (paletteOpen) {
        toolbar.classList.remove("is-dock-away");
        paintPalette(paletteName, true);
        return;
      }
      toolbar.classList.add("is-dock-away");
      paintPalette(paletteName, false);
    });
    addEventListener("resize", placeMobileChrome);
    // Pinch-zoom + orientation leaves visualViewport.scale and layout out of sync on
    // mobile browsers; fixed chrome and fitCanvas then size against stale metrics.
    const viewportMeta = document.querySelector('meta[name="viewport"]');
    const viewportBase = "width=device-width,initial-scale=1";
    let orientationSettle = 0;
    function resetPageZoom() {
      const vv = window.visualViewport;
      if (typeof vv?.resetScale === "function") {
        vv.resetScale();
        return;
      }
      if (!viewportMeta) return;
      viewportMeta.setAttribute("content", `${viewportBase},maximum-scale=1`);
      window.setTimeout(() => viewportMeta.setAttribute("content", viewportBase), 100);
    }
    function settleAfterOrientation() {
      window.clearTimeout(orientationSettle);
      resetPageZoom();
      window.scrollTo(0, 0);
      const settle = () => {
        placeMobileChrome();
        fitCanvas();
      };
      settle();
      requestAnimationFrame(settle);
      orientationSettle = window.setTimeout(() => {
        const vv = window.visualViewport;
        if (vv && vv.scale > 1.01) resetPageZoom();
        window.scrollTo(0, 0);
        settle();
      }, 300);
    }
    addEventListener("orientationchange", settleAfterOrientation);
    screen.orientation?.addEventListener("change", settleAfterOrientation);
    $("#layoutGridBtn").onclick = () => (layoutOverlay.hidden ? usePlaceTool() : useHandTool());
    function placeLayer(layer, col, row) {
      if (col === 0) layer.x = 0;
      else if (col === 2) layer.x = canvas.width - layer.w;
      else if (col === 1 && row === 1) layer.x = Math.round((canvas.width - layer.w) / 2);
      if (row === 0) layer.y = 0;
      else if (row === 2) layer.y = canvas.height - layer.h;
      else if (col === 1 && row === 1) layer.y = Math.round((canvas.height - layer.h) / 2);
    }
    function placeImage(col, row) {
      const targets = transformTargets();
      if (!targets) return;
      pushHistory();
      for (const layer of targets) placeLayer(layer, col, row);
      recordStep({ type: "place", col, row });
      render();
      useHandTool();
    }
    document.querySelectorAll("[data-place-col]").forEach((button) => {
      button.addEventListener("click", () => placeImage(+button.dataset.placeCol, +button.dataset.placeRow));
    });
    paletteOpen = false;
    toolbar.classList.add("is-dock-away");
    paintPalette("frame", false);
    async function merge(direction) {
      const group = layers.filter((l) => selected.has(l.id));
      if (group.length < 2) {
        say("Tap each image to select it. Tap a selected image again to remove it.", "warn");
        return;
      }
      const vertical = direction === "v";
      const ok = await confirmDialog({
        title: vertical ? "Merge vertically?" : "Merge horizontally?",
        message: `Merge ${group.length} selected images into one and fit the canvas to the result.`,
        accent: "yes",
      });
      if (!ok) return;
      const width = vertical ? Math.max(...group.map((l) => l.w)) : group.reduce((a, l) => a + l.w, 0),
        height = vertical ? group.reduce((a, l) => a + l.h, 0) : Math.max(...group.map((l) => l.h));
      const out = document.createElement("canvas");
      out.width = width;
      out.height = height;
      const c = out.getContext("2d");
      let offset = 0;
      for (const l of group) {
        if (vertical) {
          c.drawImage(l.img, l.sx, l.sy, l.sw, l.sh, Math.round((width - l.w) / 2), offset, l.w, l.h);
          offset += l.h;
        } else {
          c.drawImage(l.img, l.sx, l.sy, l.sw, l.sh, offset, Math.round((height - l.h) / 2), l.w, l.h);
          offset += l.w;
        }
      }
      const mergedIds = new Set(group.map((l) => l.id));
      const img = new Image();
      img.onload = () => {
        pushHistory();
        // Remove the snapshotted merge group, not the live selection (it can change while the dialog/encode runs).
        layers = layers.filter((l) => !mergedIds.has(l.id));
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        addImage(img, `Merged ${group.length} images`, true);
        say(`Merged ${group.length} images.`);
      };
      img.src = out.toDataURL("image/png");
    }
    $("#mergeH").onclick = () => merge("h");
    $("#mergeV").onclick = () => merge("v");
    $("#selectAll").onclick = () => {
      const all = layers.length > 0 && layers.every((l) => selected.has(l.id));
      if (all) {
        selected.clear();
        activeId = null;
        topId = null;
      } else {
        selected = new Set(layers.map((l) => l.id));
        const current = layers.find((l) => l.id === activeId) || layers.at(-1);
        activeId = current ? current.id : null;
        topId = current && current.visible !== false ? current.id : null;
      }
      drawList();
      render();
    };
    function duplicateName(name) {
      const match = /^(.*) copy(?: (\d+))?$/.exec(name);
      if (!match) return `${name} copy`;
      return `${match[1]} copy ${match[2] ? Number(match[2]) + 1 : 2}`;
    }
    $("#duplicateBtn").onclick = () => {
      const group = layers.filter((l) => selected.has(l.id));
      if (!group.length) {
        say("Tap an image to select it. Tap a selected image again to remove it.", "warn");
        return;
      }
      pushHistory();
      const copies = group.map((l) => ({
        id: ++idSeed,
        img: l.img,
        name: duplicateName(l.name),
        sx: l.sx,
        sy: l.sy,
        sw: l.sw,
        sh: l.sh,
        w: l.w,
        h: l.h,
        x: l.x + 16,
        y: l.y + 16,
        opacity: l.opacity,
        visible: l.visible,
      }));
      layers.push(...copies);
      selected = new Set(copies.map((l) => l.id));
      const last = copies.at(-1);
      activeId = last.id;
      topId = last.visible === false ? null : last.id;
      drawList();
      render();
    };
    function templateLabel(item) {
      return item ? `${item.name} (${item.steps.length})` : templates.length ? "Choose template" : "No saved templates";
    }
    function syncTemplateChoice() {
      const chosen = templates.find((item) => item.id === selectedTemplateId) || null;
      if (!chosen) selectedTemplateId = "";
      const label = templateLabel(chosen);
      const current = $("#templateCurrent");
      const trigger = $("#templateBtn");
      if (current) current.textContent = label;
      if (trigger) {
        trigger.title = label;
        trigger.setAttribute("aria-label", label);
      }
      for (const button of document.querySelectorAll(".template-option")) button.setAttribute("aria-checked", button.dataset.templateId === selectedTemplateId ? "true" : "false");
      $("#applySeries").disabled = !selectedTemplateId;
      $("#deleteTemplate").disabled = !selectedTemplateId;
    }
    function refreshTemplates() {
      if (!templates.some((item) => item.id === selectedTemplateId)) selectedTemplateId = "";
      const list = $("#templateList");
      if (list) {
        list.replaceChildren();
        if (!templates.length) {
          const empty = document.createElement("button");
          empty.type = "button";
          empty.disabled = true;
          empty.textContent = "No saved templates";
          list.append(empty);
        } else {
          for (const item of templates) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "template-option";
            button.setAttribute("role", "menuitemradio");
            button.dataset.templateId = item.id;
            button.setAttribute("aria-checked", item.id === selectedTemplateId ? "true" : "false");
            button.textContent = templateLabel(item);
            button.addEventListener("click", () => {
              selectedTemplateId = item.id;
              syncTemplateChoice();
            });
            list.append(button);
          }
        }
        prepareMenuItems(list.closest("[focusgroup]"));
      }
      syncTemplateChoice();
    }
    function storeTemplates() {
      try {
        localStorage.setItem("image-editor-templates", JSON.stringify(templates));
      } catch {
        say("Could not save templates in this browser.", "error");
      }
      refreshTemplates();
    }
    async function applyStepToLayer(layer, step) {
      if (step.type === "crop") {
        cropLayer(layer, step.edge, step.amount);
      } else if (step.type === "scale") {
        scaleLayer(layer, step.value, step.unit);
      } else if (step.type === "align") {
        if (step.mode === "center" || step.mode === "horizontal") layer.x = Math.round((canvas.width - layer.w) / 2);
        if (step.mode === "center" || step.mode === "vertical") layer.y = Math.round((canvas.height - layer.h) / 2);
      } else if (step.type === "edge") {
        if (step.edge === "left") layer.x = 0;
        if (step.edge === "right") layer.x = canvas.width - layer.w;
        if (step.edge === "top") layer.y = 0;
        if (step.edge === "bottom") layer.y = canvas.height - layer.h;
      } else if (step.type === "place") {
        placeLayer(layer, step.col, step.row);
      } else if (step.type === "move") {
        layer.x += step.dx;
        layer.y += step.dy;
      } else if (step.type === "transform") {
        const mode = step.mode;
        if (!mode || !layers.includes(layer)) return;
        const img = await rasterize(layer, mode);
        if (!layers.includes(layer)) return;
        applyBitmap(layer, img, mode === "left" || mode === "right");
      }
    }
    $("#recordSeries").onclick = () => {
      recording = !recording;
      if (recording) {
        recordedSteps = [];
        $("#recordSeries").classList.add("is-recording");
        $("#recordSeries").setAttribute("aria-pressed", "true");
        setIcon("#recordSeries", "stop", "Stop recording transformation series", "material-symbols filled");
        say("Recording transformations.");
      } else {
        $("#recordSeries").classList.remove("is-recording");
        $("#recordSeries").setAttribute("aria-pressed", "false");
        setIcon("#recordSeries", "radio_button_checked", "Start recording a transformation series");
        say(`Stopped recording: ${recordedSteps.length} step${recordedSteps.length === 1 ? "" : "s"}.`);
      }
    };
    $("#saveSeries").onclick = () => {
      if (recording) {
        say("Stop recording before saving the series.", "warn");
        return;
      }
      if (!recordedSteps.length) {
        say("Record at least one transformation first.", "warn");
        return;
      }
      const name = prompt("Name this transformation template:");
      if (!name?.trim()) return;
      templates.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: name.trim(), steps: recordedSteps.map((step) => ({ ...step })) });
      selectedTemplateId = templates.at(-1).id;
      storeTemplates();
      say("Transformation template saved.");
    };
    let applyingSeries = false;
    $("#applySeries").onclick = async () => {
      const template = templates.find((t) => t.id === selectedTemplateId);
      if (!template) return;
      if (applyingSeries) {
        say("A template is already running.", "warn");
        return;
      }
      const targets = layers.filter((layer) => selected.has(layer.id));
      if (!targets.length) {
        say("Select one or more images first.", "warn");
        return;
      }
      applyingSeries = true;
      $("#applySeries").disabled = true;
      try {
        pushHistory();
        for (const step of template.steps) {
          if (step.type === "fit") {
            fitCanvasToImages(targets.filter((layer) => layers.includes(layer)));
            continue;
          }
          for (const layer of targets) {
            if (!layers.includes(layer)) continue;
            await applyStepToLayer(layer, step);
          }
        }
        render();
        say(`Applied “${template.name}” to ${targets.length} image${targets.length === 1 ? "" : "s"}.`);
      } catch {
        say("Could not apply that template.", "error");
        render();
      } finally {
        applyingSeries = false;
        refreshTemplates();
      }
    };
    $("#deleteTemplate").onclick = () => {
      const id = selectedTemplateId;
      if (!id) return;
      const template = templates.find((t) => t.id === id);
      templates = templates.filter((t) => t.id !== id);
      storeTemplates();
      say(`Deleted “${template?.name || "template"}”.`);
    };
    refreshTemplates();
    async function blob() {
      return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    }
    $("#copyBtn").onclick = async () => {
      if (!layers.length) {
        say("Add an image first.", "warn");
        return;
      }
      const b = await blob();
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": b })]);
        say("Image copied to clipboard.");
      } catch {
        say("Clipboard access was blocked. Try downloading the PNG.", "error");
      }
    };
    function safePngName(name) {
      let base = String(name ?? "")
        .replace(/\.[^./\\]+$/, "")
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
        .trim()
        .replace(/^[.]+|[. ]+$/g, "");
      if (!base) base = "image";
      return `${base}.png`;
    }
    function downloadFilename() {
      if (!layers.length) return "image-editor.png";
      const layer = layers.find((l) => l.id === activeId && selected.has(l.id)) || layers.find((l) => selected.has(l.id)) || layers[0];
      return safePngName(layer.name);
    }
    $("#downloadBtn").onclick = async () => {
      const b = await blob();
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = downloadFilename();
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    let listDrag = null,
      reorder = null,
      suppressListClick = false;
    function listIsRow() {
      return getComputedStyle(layersEl).flexDirection.startsWith("row");
    }
    function reorderIndex(clientX, clientY, dragId) {
      let index = 0;
      for (const card of layersEl.querySelectorAll(".image-card")) {
        if (Number(card.dataset.id) === dragId) continue;
        const rect = card.getBoundingClientRect();
        const mid = listIsRow() ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
        if ((listIsRow() ? clientX : clientY) > mid) index++;
      }
      return index;
    }
    function syncCardOrder() {
      for (const layer of layers) {
        const card = layersEl.querySelector(`.image-card[data-id="${layer.id}"]`);
        if (card) layersEl.append(card);
      }
    }
    function placeDragGhost(x, y) {
      if (!reorder?.ghost) return;
      reorder.ghost.style.transform = `translate3d(${x - reorder.offsetX}px, ${y - reorder.offsetY}px, 0)`;
    }
    function beginReorder() {
      if (!reorder || reorder.ready) return;
      clearTimeout(reorder.timer);
      reorder.ready = true;
      reorder.before = captureState();
      reorder.card.classList.add("is-reordering");
      layersEl.classList.add("is-reordering");
      const rect = reorder.card.getBoundingClientRect();
      reorder.offsetX = reorder.x - rect.left;
      reorder.offsetY = reorder.y - rect.top;
      const ghost = reorder.card.cloneNode(true);
      const source = reorder.card.querySelector("canvas");
      const copy = ghost.querySelector("canvas");
      if (source && copy) {
        copy.width = source.width;
        copy.height = source.height;
        copy.getContext("2d").drawImage(source, 0, 0);
      }
      ghost.classList.remove("is-reordering");
      ghost.classList.add("image-drag-ghost");
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      document.body.append(ghost);
      reorder.ghost = ghost;
      placeDragGhost(reorder.x, reorder.y);
      try {
        reorder.card.setPointerCapture(reorder.pointerId);
      } catch {}
    }
    function finishReorder(e) {
      if (!reorder || e.pointerId !== reorder.pointerId) return;
      clearTimeout(reorder.timer);
      if (reorder.ready) {
        reorder.ghost?.remove();
        reorder.card.classList.remove("is-reordering");
        layersEl.classList.remove("is-reordering");
        suppressListClick = true;
        setTimeout(() => (suppressListClick = false));
        const before = reorder.before.layers.map((layer) => layer.id).join(",");
        if (reorder.moved && before !== layers.map((layer) => layer.id).join(",")) pushHistory(reorder.before);
        render();
      }
      reorder = null;
    }
    layersEl.addEventListener("pointerdown", (e) => {
      if ((e.pointerType !== "touch" && e.button !== 0) || e.target.closest("button")) return;
      const card = e.target.closest(".image-card");
      if (!card) {
        if (e.pointerType === "touch") return;
        listDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: layersEl.scrollLeft, top: layersEl.scrollTop, moved: false };
        return;
      }
      reorder = { pointerId: e.pointerId, pointerType: e.pointerType, id: Number(card.dataset.id), card, x: e.clientX, y: e.clientY, ready: false, moved: false, before: null, timer: null };
      if (e.pointerType === "touch") reorder.timer = setTimeout(beginReorder, 280);
    });
    layersEl.addEventListener(
      "pointermove",
      (e) => {
        if (reorder && e.pointerId === reorder.pointerId) {
          const distance = Math.hypot(e.clientX - reorder.x, e.clientY - reorder.y);
          if (!reorder.ready) {
            if (reorder.pointerType === "touch") {
              if (distance > 10) {
                clearTimeout(reorder.timer);
                reorder = null;
              }
            } else if (distance > 5) beginReorder();
            if (!reorder?.ready) return;
          }
          e.preventDefault();
          reorder.moved = true;
          placeDragGhost(e.clientX, e.clientY);
          const index = reorderIndex(e.clientX, e.clientY, reorder.id),
            from = layers.findIndex((layer) => layer.id === reorder.id);
          if (from !== index) {
            const [layer] = layers.splice(from, 1);
            layers.splice(index, 0, layer);
            syncCardOrder();
            render({ skipThumbs: true });
          }
          const rect = layersEl.getBoundingClientRect();
          if (listIsRow()) {
            if (e.clientX < rect.left + 36) layersEl.scrollLeft -= 14;
            else if (e.clientX > rect.right - 36) layersEl.scrollLeft += 14;
          } else if (e.clientY < rect.top + 28) layersEl.scrollTop -= 14;
          else if (e.clientY > rect.bottom - 28) layersEl.scrollTop += 14;
          return;
        }
        if (!listDrag || e.pointerId !== listDrag.id) return;
        const dx = e.clientX - listDrag.x,
          dy = e.clientY - listDrag.y;
        if (!listDrag.moved) {
          if (Math.hypot(dx, dy) < 5) return;
          listDrag.moved = true;
          layersEl.setPointerCapture(e.pointerId);
          layersEl.classList.add("is-dragging");
        }
        layersEl.scrollLeft = listDrag.left - dx;
        layersEl.scrollTop = listDrag.top - dy;
      },
      { passive: false },
    );
    layersEl.addEventListener(
      "touchmove",
      (e) => {
        if (reorder?.ready) e.preventDefault();
      },
      { passive: false },
    );
    const endListDrag = (e) => {
      finishReorder(e);
      if (!listDrag || e.pointerId !== listDrag.id) return;
      if (listDrag.moved) {
        suppressListClick = true;
        setTimeout(() => (suppressListClick = false));
      }
      layersEl.classList.remove("is-dragging");
      listDrag = null;
    };
    layersEl.addEventListener("pointerup", endListDrag);
    layersEl.addEventListener("pointercancel", endListDrag);
    layersEl.addEventListener(
      "click",
      (e) => {
        if (!suppressListClick) return;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
    new ResizeObserver(fitCanvas).observe($("#stage"));
    render();
    window.__imageEditorTest = {
      snapshot() {
        return {
          recording,
          recordedSteps: recordedSteps.map((step) => ({ ...step })),
          templates: templates.map((t) => ({ id: t.id, name: t.name, steps: t.steps.map((step) => ({ ...step })) })),
          canvas: { width: canvas.width, height: canvas.height },
          layers: layers.map((l) => ({
            id: l.id,
            name: l.name,
            x: l.x,
            y: l.y,
            w: l.w,
            h: l.h,
            sx: l.sx,
            sy: l.sy,
            sw: l.sw,
            sh: l.sh,
            visible: l.visible !== false,
            opacity: l.opacity ?? 1,
          })),
          selected: [...selected],
          activeId,
          undo: undoStack.length,
          redo: redoStack.length,
          applyingSeries,
        };
      },
      sample(x, y) {
        const d = ctx.getImageData(Math.max(0, Math.min(canvas.width - 1, x)), Math.max(0, Math.min(canvas.height - 1, y)), 1, 1).data;
        return [d[0], d[1], d[2], d[3]];
      },
      dataUrl() {
        return canvas.toDataURL("image/png");
      },
      setSelected(ids) {
        selected = new Set(ids);
        activeId = ids.find((id) => layers.some((l) => l.id === id)) ?? null;
        topId = null;
        const restored = layers.find((layer) => layer.id === activeId);
        if (restored && restored.visible !== false) topId = restored.id;
        drawList();
        render();
      },
      setLayerXY(id, x, y) {
        const layer = layers.find((item) => item.id === id);
        if (!layer) return false;
        layer.x = x;
        layer.y = y;
        render();
        return true;
      },
    };
  })();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootEditor);
else bootEditor();
