(() => {
  "use strict";

  const API_BASE = "https://scriptblox.com";
  const MAX_PAGE_ATTEMPTS = 5;

  const FALLBACK_IMG =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="225" viewBox="0 0 400 225">' +
      '<rect width="400" height="225" fill="#141416"/>' +
      '<path d="M150 80l-40 32 40 32M250 80l40 32-40 32" stroke="#3a3a3f" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</svg>"
    );

  const els = {
    searchInput: document.getElementById("searchInput"),
    filterChips: document.getElementById("filterChips"),
    sortSelect: document.getElementById("sortSelect"),
    featuredRow: document.getElementById("featuredRow"),
    featuredSkeleton: document.getElementById("featuredSkeleton"),
    resultsTitle: document.getElementById("resultsTitle"),
    resultsCount: document.getElementById("resultsCount"),
    grid: document.getElementById("scriptGrid"),
    gridStatus: document.getElementById("gridStatus"),
    loadMoreBtn: document.getElementById("loadMoreBtn"),
    toast: document.getElementById("toast"),
    toastText: document.getElementById("toastText"),
    cardTemplate: document.getElementById("cardTemplate"),
  };

  const state = {
    query: "",
    filter: "all",
    sort: "views",
    page: 1,
    totalPages: 1,
    hasMore: true,
    loading: false,
    requestToken: 0,
  };

  const scriptsById = new Map();

  // ---------- helpers ----------

  function imgUrl(path) {
    if (!path) return FALLBACK_IMG;
    return /^https?:\/\//.test(path) ? path : API_BASE + path;
  }

  function formatNum(n) {
    n = Number(n) || 0;
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
    if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
    return String(n);
  }

  function debounce(fn, wait) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), wait);
    };
  }

  let toastTimer;
  function showToast(msg) {
    els.toastText.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2400);
  }

  function filterFn() {
    switch (state.filter) {
      case "free": return (s) => s.scriptType === "free";
      case "paid": return (s) => s.scriptType === "paid";
      case "verified": return (s) => s.verified === true;
      case "key": return (s) => s.key === true;
      case "universal": return (s) => s.isUniversal === true;
      default: return () => true;
    }
  }

  // ---------- API ----------

  async function fetchOnePage(page) {
    let url;
    if (state.query) {
      url = `${API_BASE}/api/script/search?q=${encodeURIComponent(state.query)}&page=${page}`;
    } else {
      url = `${API_BASE}/api/script/fetch?page=${page}&sortBy=${state.sort}&order=desc`;
      if (state.filter === "free") url += "&mode=free";
      if (state.filter === "paid") url += "&mode=paid";
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    const data = await res.json();
    const result = data.result || {};
    return {
      items: result.scripts || [],
      totalPages: result.totalPages || 1,
    };
  }

  // ---------- rendering ----------

  function makeBadge(type, label) {
    const span = document.createElement("span");
    span.className = `badge badge-${type}`;
    span.textContent = label;
    return span;
  }

  function buildCard(script, featured) {
    const node = els.cardTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.id = script._id;
    scriptsById.set(script._id, script);

    const img = node.querySelector(".card-img");
    img.src = imgUrl(script.image);
    img.alt = script.title || "";
    img.onerror = () => {
      img.onerror = null;
      img.src = FALLBACK_IMG;
    };

    const badges = node.querySelector(".badges");
    if (featured) badges.appendChild(makeBadge("featured", "Featured"));
    if (script.key) badges.appendChild(makeBadge("key", "Key"));
    if (script.verified) badges.appendChild(makeBadge("trusted", "Trusted"));
    else badges.appendChild(makeBadge("unsafe", "Unverified"));
    if (script.isPatched) badges.appendChild(makeBadge("patched", "Patched"));
    if (script.scriptType === "paid") badges.appendChild(makeBadge("paid", "Paid"));

    node.querySelector(".card-title").textContent = script.title || "Untitled script";
    node.querySelector(".card-title").title = script.title || "";
    node.querySelector(".card-game").textContent = script.game?.name || "Universal";
    node.querySelector(".meta-views-num").textContent = formatNum(script.views);
    node.querySelector(".meta-likes-num").textContent = formatNum(script.likeCount);

    return node;
  }

  function renderFeatured(items) {
    els.featuredRow.innerHTML = "";
    if (!items.length) {
      els.featuredRow.innerHTML = '<p class="grid-status">No featured scripts right now.</p>';
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((s) => frag.appendChild(buildCard(s, true)));
    els.featuredRow.appendChild(frag);
  }

  function renderCards(items, reset) {
    if (reset) els.grid.innerHTML = "";
    const frag = document.createDocumentFragment();
    items.forEach((s) => frag.appendChild(buildCard(s, false)));
    els.grid.appendChild(frag);
  }

  function updateStatus(message, isError) {
    els.gridStatus.textContent = message || "";
    els.gridStatus.classList.toggle("error", !!isError);
  }

  function updateLoadMoreUI() {
    els.loadMoreBtn.hidden = els.grid.children.length === 0 && state.loading;
    els.loadMoreBtn.disabled = state.loading;
    els.loadMoreBtn.hidden = !state.hasMore;
    els.loadMoreBtn.textContent = state.loading ? "Loading..." : "Load More";
  }

  // ---------- data flow ----------

  async function loadPage(reset) {
    if (state.loading) return;
    if (!reset && !state.hasMore) return;

    state.loading = true;
    const token = ++state.requestToken;
    if (reset) {
      state.page = 1;
      state.hasMore = true;
      els.grid.innerHTML = "";
      updateStatus("Loading scripts...");
    }
    updateLoadMoreUI();

    try {
      let collected = [];
      let attempts = 0;
      let sawAnyPage = false;

      while (attempts < MAX_PAGE_ATTEMPTS) {
        const { items, totalPages } = await fetchOnePage(state.page);
        if (token !== state.requestToken) return; // stale request, drop it
        sawAnyPage = true;
        state.totalPages = totalPages;
        collected = collected.concat(items.filter(filterFn()));
        const morePagesExist = state.page < totalPages;
        state.page += 1;
        state.hasMore = morePagesExist;
        attempts += 1;
        if (collected.length > 0 || !morePagesExist) break;
      }

      if (token !== state.requestToken) return;

      renderCards(collected, reset);

      if (els.grid.children.length === 0) {
        updateStatus(sawAnyPage ? "No scripts matched your search." : "");
      } else {
        updateStatus("");
      }

      els.resultsCount.textContent =
        els.grid.children.length > 0 ? `${els.grid.children.length} shown · page ${state.page - 1} of ${state.totalPages}` : "";
    } catch (err) {
      if (token !== state.requestToken) return;
      updateStatus("Couldn't reach ScriptBlox. Check your connection and try again.", true);
      state.hasMore = false;
    } finally {
      if (token === state.requestToken) {
        state.loading = false;
        updateLoadMoreUI();
      }
    }
  }

  async function loadFeatured() {
    try {
      const { items } = await fetchFeaturedPage();
      renderFeatured(items.slice(0, 10));
    } catch (err) {
      els.featuredRow.innerHTML = '<p class="grid-status error">Couldn\'t load featured scripts.</p>';
    }
  }

  async function fetchFeaturedPage() {
    const url = `${API_BASE}/api/script/fetch?page=1&sortBy=views&order=desc`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    const data = await res.json();
    return { items: data.result?.scripts || [] };
  }

  // ---------- actions ----------

  function sendToStudio(script) {
    const payload = {
      action: "execute",
      script: script.script,
      title: script.title,
      game: script.game?.name || null,
      id: script._id,
      requiresKey: !!script.key,
    };
    const bridge = window.chrome && window.chrome.webview;
    if (bridge && typeof bridge.postMessage === "function") {
      try {
        bridge.postMessage(payload);
        showToast(`Sent "${script.title}" to Studio`);
        return;
      } catch (err) {
        // fall through to clipboard fallback
      }
    }
    copyScript(script, true);
  }

  function copyScript(script, isFallback) {
    if (!navigator.clipboard) {
      showToast("Clipboard unavailable");
      return;
    }
    navigator.clipboard
      .writeText(script.script || "")
      .then(() => showToast(isFallback ? "Studio bridge unavailable — copied instead" : "Script copied to clipboard"))
      .catch(() => showToast("Could not copy script"));
  }

  function handleGridClick(e) {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const card = e.target.closest(".card");
    if (!card) return;
    const script = scriptsById.get(card.dataset.id);
    if (!script) return;
    if (btn.dataset.action === "get") sendToStudio(script);
    else if (btn.dataset.action === "copy") copyScript(script, false);
  }

  // ---------- wiring ----------

  const debouncedSearch = debounce(() => {
    state.query = els.searchInput.value.trim();
    loadPage(true);
  }, 350);

  els.searchInput.addEventListener("input", debouncedSearch);

  els.filterChips.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    els.filterChips.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    state.filter = chip.dataset.filter;
    loadPage(true);
  });

  els.sortSelect.addEventListener("change", () => {
    state.sort = els.sortSelect.value;
    loadPage(true);
  });

  els.loadMoreBtn.addEventListener("click", () => loadPage(false));
  els.grid.addEventListener("click", handleGridClick);
  els.featuredRow.addEventListener("click", handleGridClick);

  // ---------- init ----------

  loadFeatured();
  loadPage(true);
})();
