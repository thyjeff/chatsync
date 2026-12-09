const DEFAULT_SERVER = "http://127.0.0.1:8765";

const serverStatusEl = document.getElementById("serverStatus");
const serverStatusTextEl = document.getElementById("serverStatusText");
const headerSaveDirEl = document.getElementById("headerSaveDir");
const headerOpenDirBtn = document.getElementById("headerOpenDir");
const headerChangeDirBtn = document.getElementById("headerChangeDir");

const setupViewEl = document.getElementById("setupView");
const mainShellEl = document.getElementById("mainShell");
const setupDirInput = document.getElementById("setupDirInput");
const setupBrowseBtn = document.getElementById("setupBrowseBtn");
const setupSyncMode = document.getElementById("setupSyncMode");
const setupSaveBtn = document.getElementById("setupSaveBtn");

const platformTabBtn = document.getElementById("platformTabBtn");
const syncedTabBtn = document.getElementById("syncedTabBtn");
const cloudTabBtn = document.getElementById("cloudTabBtn");

const curTitleEl = document.getElementById("curTitle");
const curIdEl = document.getElementById("curId");
const curBadgeEl = document.getElementById("curBadge");
const curToggleSwitch = document.getElementById("curToggleSwitch");
const syncNowBtn = document.getElementById("syncNowBtn");
const refreshListBtn = document.getElementById("refreshListBtn");

const sidebarHeadingEl = document.getElementById("sidebarHeading");
const sidebarCountEl = document.getElementById("sidebarCount");
const sidebarSearchEl = document.getElementById("sidebarSearch");
const sidebarListEl = document.getElementById("sidebarList");
const selectAllBtn = document.getElementById("selectAllBtn");
const clearAllBtn = document.getElementById("clearAllBtn");

const searchInput = document.getElementById("searchInput");
const syncedListEl = document.getElementById("syncedList");

const syncModeEl = document.getElementById("syncMode");
const saveDirInput = document.getElementById("saveDirInput");
const browseDirBtn = document.getElementById("browseDirBtn");
const saveDirBtn = document.getElementById("saveDirBtn");
const presetsListEl = document.getElementById("presetsList");
const serverUrlEl = document.getElementById("serverUrl");
const saveServerBtn = document.getElementById("saveServer");
const toastEl = document.getElementById("toast");

const cloudTitleEl = document.getElementById("cloudTitle");
const cloudBadgeEl = document.getElementById("cloudBadge");
const cloudLastSyncEl = document.getElementById("cloudLastSync");
const cloudEnabledSwitch = document.getElementById("cloudEnabledSwitch");
const cloudErrorBoxEl = document.getElementById("cloudErrorBox");
const cloudPrimaryBtn = document.getElementById("cloudPrimaryBtn");
const cloudProviderSelect = document.getElementById("cloudProviderSelect");
const githubFieldsEl = document.getElementById("githubFields");
const gdriveFieldsEl = document.getElementById("gdriveFields");
const cloudRepoInput = document.getElementById("cloudRepoInput");
const cloudRemoteSelect = document.getElementById("cloudRemoteSelect");
const cloudFolderInput = document.getElementById("cloudFolderInput");
const cloudSaveConfigBtn = document.getElementById("cloudSaveConfigBtn");
const cloudSaveGdriveBtn = document.getElementById("cloudSaveGdriveBtn");

let cloudStateCache = {};

let activeTab = null;
let activePlatform = null;
let currentChat = null;
let sidebarChats = [];
let allSyncedChats = [];
let sourceFilter = "all";

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.style.display = "block";
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    toastEl.style.display = "none";
  }, 2200);
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sendBg(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
}

function safeSendTab(tabId, msg, onDone) {
  if (!tabId) return;
  try {
    chrome.tabs.sendMessage(tabId, msg, (resp) => {
      void chrome.runtime.lastError;
      if (typeof onDone === "function") onDone(resp);
    });
  } catch {
    // Tab may not have content script
  }
}

function detectPlatform(url) {
  if (!url) return null;
  if (/chatgpt\.com|chat\.openai\.com/.test(url)) return "chatgpt";
  if (/gemini\.google\.com/.test(url)) return "gemini";
  return null;
}

function parseTabInfo(tab) {
  const url = tab?.url || "";
  const g = url.match(/gemini\.google\.com\/(?:u\/\d+\/)?app\/([a-zA-Z0-9_-]+)/);
  if (g) {
    const title = (tab.title || "Gemini Chat").replace(/\s*[-–|]\s*(Google )?Gemini$/i, "").trim();
    return { source: "gemini", chatId: g[1], title };
  }
  const c = url.match(/(?:chatgpt\.com|chat\.openai\.com)\/(?:g\/[^/]+\/)?c\/([a-zA-Z0-9_-]+)/);
  if (c) {
    const title = (tab.title || "ChatGPT Chat").replace(/\s*[-–|]\s*ChatGPT$/i, "").trim();
    return { source: "chatgpt", chatId: c[1], title };
  }
  return null;
}

function switchTab(name) {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === name);
  });
  document.querySelectorAll(".panel").forEach((p) => {
    p.classList.toggle("active", p.id === `panel-${name}`);
  });
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

headerChangeDirBtn.addEventListener("click", () => {
  setupViewEl.style.display = "none";
  mainShellEl.style.display = "block";
  switchTab("settings");
});
headerOpenDirBtn.addEventListener("click", () => sendBg({ type: "API_POST", path: "/open", body: {} }));

document.querySelectorAll(".chip[data-source]").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".chip[data-source]").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    sourceFilter = chip.dataset.source;
    renderSyncedList();
  });
});

searchInput.addEventListener("input", renderSyncedList);
sidebarSearchEl.addEventListener("input", renderSidebarList);

async function getStorageSettings() {
  return chrome.storage.local.get({
    syncMode: "all",
    serverUrl: DEFAULT_SERVER,
    enabledChats: {},
    mutedChats: {},
  });
}

async function isChatEnabled(chatId, settings) {
  if (!chatId || chatId === "home") return false;
  if (settings.syncMode === "all") return !settings.mutedChats[chatId];
  return Boolean(settings.enabledChats[chatId]);
}

async function setChatEnabled(chatId, title, enable) {
  const s = await getStorageSettings();
  if (s.syncMode === "all") {
    if (enable) delete s.mutedChats[chatId];
    else s.mutedChats[chatId] = title;
  } else {
    if (enable) s.enabledChats[chatId] = title;
    else delete s.enabledChats[chatId];
  }
  await chrome.storage.local.set({
    enabledChats: s.enabledChats,
    mutedChats: s.mutedChats,
  });
  return s;
}

async function ensureContentScriptAndScan() {
  if (!activeTab?.id || !activePlatform) {
    sidebarChats = [];
    await renderSidebarList();
    return;
  }

  const label = activePlatform === "chatgpt" ? "ChatGPT" : "Gemini";
  platformTabBtn.textContent = `${label}`;
  sidebarHeadingEl.textContent = `${label} Conversations`;

  const tryScan = () =>
    new Promise((resolve) => {
      chrome.tabs.sendMessage(activeTab.id, { type: "GET_SIDEBAR_CHATS" }, (resp) => {
        if (chrome.runtime.lastError || !resp?.ok) resolve(null);
        else resolve(resp);
      });
    });

  let resp = await tryScan();
  if (!resp) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        files: ["content.js"],
      });
      resp = await tryScan();
    } catch {
      resp = null;
    }
  }

  if (resp?.chats) {
    sidebarChats = resp.chats;
    if (resp.currentChatId && resp.currentChatId !== "home") {
      currentChat = {
        source: resp.source || activePlatform,
        chatId: resp.currentChatId,
        title: resp.currentTitle || currentChat?.title || "Active Chat",
      };
    }
  } else {
    sidebarChats = [];
  }

  await renderCurrentTabCard();
  await renderSidebarList();
}

async function renderCurrentTabCard() {
  const s = await getStorageSettings();
  syncModeEl.value = s.syncMode;
  setupSyncMode.value = s.syncMode;
  serverUrlEl.value = s.serverUrl;

  if (!currentChat) {
    curTitleEl.textContent = activePlatform
      ? `No ${activePlatform === "chatgpt" ? "ChatGPT" : "Gemini"} chat open`
      : "No AI chat tab active";
    curIdEl.textContent = activePlatform ? "Select a chat below" : "Open chatgpt.com or gemini.google.com";
    curBadgeEl.className = `badge ${activePlatform || "neutral"}`;
    curBadgeEl.textContent = activePlatform || "—";
    curToggleSwitch.checked = false;
    curToggleSwitch.disabled = true;
    syncNowBtn.disabled = true;
    return;
  }

  curTitleEl.textContent = currentChat.title;
  curIdEl.textContent = currentChat.chatId;
  curBadgeEl.className = `badge ${currentChat.source}`;
  curBadgeEl.textContent = currentChat.source;
  curToggleSwitch.disabled = false;
  syncNowBtn.disabled = false;
  curToggleSwitch.checked = await isChatEnabled(currentChat.chatId, s);
}

async function renderSidebarList() {
  if (!activePlatform) {
    sidebarCountEl.textContent = "0";
    sidebarListEl.innerHTML = `
      <div class="empty">
        Open <strong>ChatGPT</strong> or <strong>Gemini</strong> to see &amp; choose which chats sync.
        <div class="row" style="justify-content:center; margin-top:10px;">
          <button class="btn secondary xs" id="openGptQuick">Open ChatGPT</button>
          <button class="btn secondary xs" id="openGemQuick">Open Gemini</button>
        </div>
      </div>`;
    document.getElementById("openGptQuick")?.addEventListener("click", () => chrome.tabs.create({ url: "https://chatgpt.com" }));
    document.getElementById("openGemQuick")?.addEventListener("click", () => chrome.tabs.create({ url: "https://gemini.google.com" }));
    return;
  }

  const s = await getStorageSettings();
  const q = sidebarSearchEl.value.trim().toLowerCase();
  const syncedById = new Map(allSyncedChats.map((c) => [c.chatId, c]));

  const filtered = sidebarChats.filter((c) => !q || c.title.toLowerCase().includes(q));
  sidebarCountEl.textContent = String(sidebarChats.length);

  if (!filtered.length) {
    sidebarListEl.innerHTML = `<div class="empty">${
      sidebarChats.length
        ? "No chats match your filter."
        : "No sidebar chats found yet. Scroll your sidebar or click Refresh."
    }</div>`;
    return;
  }

  sidebarListEl.innerHTML = "";
  for (const chat of filtered) {
    const enabled = await isChatEnabled(chat.chatId, s);
    const syncedInfo = syncedById.get(chat.chatId);

    const row = document.createElement("div");
    row.className = `chat-row ${enabled ? "is-enabled" : ""}`;

    const metaBadges = [];
    if (chat.isCurrent) metaBadges.push(`<span class="pill-mini">Active</span>`);
    if (syncedInfo) metaBadges.push(`<span class="pill-mini synced">Synced · ${syncedInfo.turnCount} turns</span>`);
    else if (enabled) metaBadges.push(`<span>Auto-sync ready</span>`);
    else metaBadges.push(`<span>Excluded</span>`);

    row.innerHTML = `
      <label class="switch" title="Toggle sync for this chat">
        <input type="checkbox" ${enabled ? "checked" : ""} />
        <span class="slider"></span>
      </label>
      <div class="chat-row-info">
        <div class="chat-row-title" title="${escapeHtml(chat.title)}">${escapeHtml(chat.title)}</div>
        <div class="chat-row-meta">${metaBadges.join("")}</div>
      </div>
      <button class="btn secondary xs" data-act="open">Open</button>
    `;

    const checkbox = row.querySelector('input[type="checkbox"]');
    checkbox.addEventListener("change", async () => {
      await setChatEnabled(chat.chatId, chat.title, checkbox.checked);
      if (currentChat && currentChat.chatId === chat.chatId) {
        curToggleSwitch.checked = checkbox.checked;
      }
      if (activeTab?.id) {
        safeSendTab(activeTab.id, {
          type: checkbox.checked && chat.isCurrent ? "FORCE_SYNC_FROM_POPUP" : "REFRESH_BADGE",
        });
      }
      if (checkbox.checked && chat.isCurrent) {
        setTimeout(loadServerState, 700);
      }
      renderSidebarList();
    });

    row.querySelector('[data-act="open"]').addEventListener("click", async () => {
      if (!checkbox.checked) await setChatEnabled(chat.chatId, chat.title, true);
      if (activeTab?.id) {
        chrome.tabs.update(activeTab.id, { url: chat.url });
        showToast("Opening & syncing chat…");
      }
    });

    sidebarListEl.appendChild(row);
  }
}

async function loadServerState() {
  const res = await sendBg({ type: "GEMINI_HEALTH" });
  if (!res?.ok) {
    serverStatusEl.className = "status-pill err";
    serverStatusTextEl.textContent = "Offline";
    headerSaveDirEl.textContent = "Server offline — run server.py";
    setupViewEl.style.display = "none";
    mainShellEl.style.display = "block";
    syncedListEl.innerHTML = `<div class="empty">Sync server is offline.<br/>Run <code>python3 tools/gemini_sync/server.py</code></div>`;
    return;
  }

  serverStatusEl.className = "status-pill ok";
  serverStatusTextEl.textContent = "Online";

  const { saveDir, configured, presets } = res.data;
  headerSaveDirEl.textContent = saveDir || "";
  headerSaveDirEl.title = saveDir || "";
  saveDirInput.value = saveDir || "";
  setupDirInput.value = saveDir || "";

  if (!configured) {
    setupViewEl.style.display = "block";
    mainShellEl.style.display = "none";
  } else {
    setupViewEl.style.display = "none";
    mainShellEl.style.display = "block";
  }
  renderPresets(presets || [], saveDir);

  const chatsRes = await sendBg({ type: "API_GET", path: "/chats" });
  if (chatsRes?.ok) {
    allSyncedChats = chatsRes.data?.chats || [];
    syncedTabBtn.textContent = `Library (${allSyncedChats.length})`;
    renderSyncedList();
    renderSidebarList();
  }
}

async function loadCloudState(refresh = false) {
  const path = refresh ? "/cloud/status?refresh=1" : "/cloud/status";
  const res = await sendBg({ type: "API_GET", path });
  if (!res?.ok) return;
  const c = res.data;
  cloudStateCache = c;
  const provider = c.provider || "github";

  cloudEnabledSwitch.checked = Boolean(c.enabled);
  cloudProviderSelect.value = provider;
  cloudRepoInput.value = c.repoUrl || "";
  cloudFolderInput.value = c.folder || "AI_Chat_Sync";

  githubFieldsEl.style.display = provider === "github" ? "block" : "none";
  gdriveFieldsEl.style.display = provider === "gdrive" ? "block" : "none";
  cloudTitleEl.textContent = provider === "github" ? "GitHub Live Sync" : "Google Drive Live Sync";

  cloudRemoteSelect.innerHTML = "";
  const remotes = c.remotes?.length ? c.remotes : [c.remote || "gdrive"];
  for (const r of remotes) {
    const opt = document.createElement("option");
    opt.value = r;
    opt.textContent = r;
    if (r === c.remote) opt.selected = true;
    cloudRemoteSelect.appendChild(opt);
  }

  if (c.connected) {
    cloudBadgeEl.className = "badge chatgpt";
    cloudBadgeEl.textContent = c.enabled ? "Live Syncing" : "Connected";
    cloudTabBtn.textContent = c.enabled ? "Cloud ●" : "Cloud";
    cloudErrorBoxEl.style.display = "none";
    cloudPrimaryBtn.textContent = provider === "github" ? "Open GitHub Repo" : "Switch Google Account";
  } else {
    cloudBadgeEl.className = "badge neutral";
    cloudBadgeEl.textContent = provider === "github" ? "Not Connected" : "Sign-In Needed";
    cloudTabBtn.textContent = "Cloud";
    cloudPrimaryBtn.textContent = provider === "github" ? "Verify & Sync Repo" : "Connect Google Drive (Browser)";
    if (c.lastError) {
      cloudErrorBoxEl.textContent = c.lastError;
      cloudErrorBoxEl.style.display = "block";
    } else {
      cloudErrorBoxEl.style.display = "none";
    }
  }
  cloudLastSyncEl.textContent = c.lastSync ? `Synced ${c.lastSync}` : "Syncs live as you chat";
}

function renderPresets(presets, activeDir) {
  presetsListEl.innerHTML = "";
  for (const p of presets) {
    const btn = document.createElement("button");
    btn.className = "preset-chip";
    btn.textContent = p === activeDir ? `✓ ${p}` : p;
    btn.title = `Switch save folder to ${p}`;
    btn.addEventListener("click", () => updateSaveDir(p));
    presetsListEl.appendChild(btn);
  }
}

function renderSyncedList() {
  const q = searchInput.value.trim().toLowerCase();
  const filtered = allSyncedChats.filter((c) => {
    if (sourceFilter !== "all" && c.source !== sourceFilter) return false;
    if (!q) return true;
    return (
      (c.title || "").toLowerCase().includes(q) ||
      (c.lastUserPreview || "").toLowerCase().includes(q) ||
      (c.folder || "").toLowerCase().includes(q)
    );
  });

  if (!filtered.length) {
    syncedListEl.innerHTML = `<div class="empty">No saved chats match this filter yet.</div>`;
    return;
  }

  syncedListEl.innerHTML = "";
  for (const c of filtered) {
    const card = document.createElement("div");
    card.className = "synced-card";
    const badgeClass = c.source === "chatgpt" ? "chatgpt" : "gemini";
    card.innerHTML = `
      <div class="synced-top">
        <span class="synced-title" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</span>
        <span class="badge ${badgeClass}">${escapeHtml(c.source)}</span>
      </div>
      <div class="synced-meta">${c.turnCount} turns · ${escapeHtml(c.folder)}</div>
      <div class="synced-preview">${escapeHtml(c.lastUserPreview || c.updatedAt)}</div>
      <div class="synced-actions">
        <select class="target-select" data-act="target" title="Destination">
          <option value="local" ${c.target === "local" ? "selected" : ""}>Local only</option>
          <option value="both" ${c.target === "both" ? "selected" : ""}>Local + Cloud</option>
          <option value="cloud" ${c.target === "cloud" ? "selected" : ""}>Cloud focus</option>
        </select>
        <button data-act="copy">Copy @latest</button>
        <button data-act="open-url">Chat</button>
        <button data-act="open-dir">Folder</button>
        <button data-act="delete" class="danger">×</button>
      </div>
    `;

    card.querySelector('[data-act="target"]').addEventListener("change", async (e) => {
      const tgt = e.target.value;
      await sendBg({ type: "API_POST", path: "/cloud/target", body: { chatId: c.chatId, target: tgt } });
      showToast(`Destination: ${tgt}`);
    });
    card.querySelector('[data-act="copy"]').addEventListener("click", async () => {
      await navigator.clipboard.writeText(c.latestPath);
      showToast("Copied latest.md path");
    });
    card.querySelector('[data-act="open-url"]').addEventListener("click", () => {
      if (c.url) chrome.tabs.create({ url: c.url });
    });
    card.querySelector('[data-act="open-dir"]').addEventListener("click", async () => {
      await sendBg({ type: "API_POST", path: "/open", body: { chatId: c.chatId } });
    });
    card.querySelector('[data-act="delete"]').addEventListener("click", async () => {
      await sendBg({ type: "API_POST", path: "/delete", body: { chatId: c.chatId, deleteFiles: false } });
      showToast(`Removed "${c.title}"`);
      loadServerState();
    });

    syncedListEl.appendChild(card);
  }
}

async function updateSaveDir(newDir) {
  if (!newDir) return;
  const res = await sendBg({ type: "API_POST", path: "/config", body: { saveDir: newDir } });
  if (res?.ok) {
    showToast("Save folder confirmed");
    await loadServerState();
  } else {
    showToast(res?.data?.error || "Failed to update folder");
  }
}

async function browseFolder(targetInput) {
  showToast("Opening folder picker…");
  const res = await sendBg({ type: "API_POST", path: "/browse", body: {} });
  if (res?.ok && res.data?.ok && res.data?.path) {
    targetInput.value = res.data.path;
  }
}

setupBrowseBtn.addEventListener("click", () => browseFolder(setupDirInput));
browseDirBtn.addEventListener("click", () => browseFolder(saveDirInput));
setupSaveBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ syncMode: setupSyncMode.value });
  await updateSaveDir(setupDirInput.value.trim());
  await renderCurrentTabCard();
  await renderSidebarList();
  if (activeTab?.id) safeSendTab(activeTab.id, { type: "FORCE_SYNC_FROM_POPUP" });
});
saveDirBtn.addEventListener("click", () => updateSaveDir(saveDirInput.value.trim()));

curToggleSwitch.addEventListener("change", async () => {
  if (!currentChat) return;
  await setChatEnabled(currentChat.chatId, currentChat.title, curToggleSwitch.checked);
  if (activeTab?.id) {
    safeSendTab(activeTab.id, {
      type: curToggleSwitch.checked ? "FORCE_SYNC_FROM_POPUP" : "REFRESH_BADGE",
    });
  }
  if (curToggleSwitch.checked) setTimeout(loadServerState, 700);
  renderSidebarList();
});

syncNowBtn.addEventListener("click", async () => {
  if (!activeTab?.id || !currentChat) return;
  await setChatEnabled(currentChat.chatId, currentChat.title, true);
  curToggleSwitch.checked = true;
  safeSendTab(activeTab.id, { type: "FORCE_SYNC_FROM_POPUP" }, () => {
    showToast("Syncing current chat…");
    setTimeout(loadServerState, 700);
  });
});

refreshListBtn.addEventListener("click", async () => {
  await ensureContentScriptAndScan();
  showToast(`Found ${sidebarChats.length} chats`);
});

selectAllBtn.addEventListener("click", async () => {
  if (!sidebarChats.length) return;
  const s = await getStorageSettings();
  for (const c of sidebarChats) {
    if (s.syncMode === "all") delete s.mutedChats[c.chatId];
    else s.enabledChats[c.chatId] = c.title;
  }
  await chrome.storage.local.set({ enabledChats: s.enabledChats, mutedChats: s.mutedChats });
  await renderCurrentTabCard();
  await renderSidebarList();
  showToast(`Enabled ${sidebarChats.length} chats`);
});

clearAllBtn.addEventListener("click", async () => {
  if (!sidebarChats.length) return;
  const s = await getStorageSettings();
  for (const c of sidebarChats) {
    if (s.syncMode === "all") s.mutedChats[c.chatId] = c.title;
    else delete s.enabledChats[c.chatId];
  }
  await chrome.storage.local.set({ enabledChats: s.enabledChats, mutedChats: s.mutedChats });
  await renderCurrentTabCard();
  await renderSidebarList();
  showToast("Cleared platform selection");
});

syncModeEl.addEventListener("change", async () => {
  await chrome.storage.local.set({ syncMode: syncModeEl.value });
  if (activeTab?.id) safeSendTab(activeTab.id, { type: "REFRESH_BADGE" });
  await renderCurrentTabCard();
  await renderSidebarList();
  showToast("Sync mode updated");
});

saveServerBtn.addEventListener("click", async () => {
  const url = serverUrlEl.value.trim() || DEFAULT_SERVER;
  await chrome.storage.local.set({ serverUrl: url });
  showToast("Server URL saved");
  loadServerState();
});

cloudEnabledSwitch.addEventListener("change", async () => {
  await sendBg({
    type: "API_POST",
    path: "/cloud/config",
    body: { enabled: cloudEnabledSwitch.checked },
  });
  showToast(cloudEnabledSwitch.checked ? "Live cloud sync enabled" : "Live cloud sync paused");
  loadCloudState(false);
});

cloudProviderSelect.addEventListener("change", async () => {
  await sendBg({
    type: "API_POST",
    path: "/cloud/config",
    body: { provider: cloudProviderSelect.value },
  });
  loadCloudState(true);
});

async function saveCloudSettings() {
  await sendBg({
    type: "API_POST",
    path: "/cloud/config",
    body: {
      provider: cloudProviderSelect.value,
      repoUrl: cloudRepoInput.value.trim(),
      remote: cloudRemoteSelect.value,
      folder: cloudFolderInput.value.trim() || "AI_Chat_Sync",
      enabled: true,
    },
  });
  showToast("Cloud config saved & syncing…");
  setTimeout(() => loadCloudState(true), 700);
}

cloudSaveConfigBtn.addEventListener("click", saveCloudSettings);
cloudSaveGdriveBtn.addEventListener("click", saveCloudSettings);

cloudPrimaryBtn.addEventListener("click", async () => {
  const provider = cloudProviderSelect.value;
  if (provider === "github") {
    if (cloudStateCache.connected && cloudRepoInput.value.trim()) {
      chrome.tabs.create({ url: cloudRepoInput.value.trim() });
      return;
    }
    await saveCloudSettings();
    return;
  }

  cloudPrimaryBtn.disabled = true;
  cloudPrimaryBtn.textContent = "Opening Google Sign-In…";
  const res = await sendBg({ type: "API_POST", path: "/cloud/reconnect", body: {} });
  cloudPrimaryBtn.disabled = false;
  if (res?.ok && res.data?.ok && res.data?.authUrl) {
    chrome.tabs.create({ url: res.data.authUrl });
    showToast("Finish Google sign-in in the new tab");
    const poll = setInterval(async () => {
      await loadCloudState(false);
      if (cloudBadgeEl.textContent === "Live Syncing" || cloudBadgeEl.textContent === "Connected") {
        clearInterval(poll);
      }
    }, 2000);
    setTimeout(() => clearInterval(poll), 60000);
  } else {
    loadCloudState(false);
    showToast(res?.data?.error || "Could not start Google sign-in");
  }
});

chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
  activeTab = tabs[0] || null;
  activePlatform = detectPlatform(activeTab?.url);
  currentChat = parseTabInfo(activeTab);
  await renderCurrentTabCard();
  await Promise.allSettled([
    loadServerState(),
    ensureContentScriptAndScan(),
    loadCloudState(false),
  ]);
});
