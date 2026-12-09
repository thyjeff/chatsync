(() => {
  const SCRIPT_VERSION = "2.3.2";
  if (window.__AI_CHAT_SYNC_VERSION__ === SCRIPT_VERSION) return;
  window.__AI_CHAT_SYNC_VERSION__ = SCRIPT_VERSION;
  document.getElementById("ai-chat-local-sync-pill")?.remove();
  document.getElementById("gemini-local-sync-pill")?.remove();

  const DEBOUNCE_MS = 2500;
  let debounceTimer = null;
  let lastPayloadKey = "";
  let lastUrl = location.href;
  let containerEl = null;
  let dotEl = null;
  let mainBtn = null;
  let toggleBtn = null;

  const DEFAULT_SETTINGS = {
    syncMode: "all",
    enabledChats: {},
    mutedChats: {},
  };

  async function getSettings() {
    return chrome.storage.local.get(DEFAULT_SETTINGS);
  }

  async function isChatEnabled(chatId) {
    if (!chatId || chatId === "home") return false;
    const s = await getSettings();
    if (s.syncMode === "all") return !s.mutedChats[chatId];
    return Boolean(s.enabledChats[chatId]);
  }

  async function setChatEnabled(chatId, title, enable) {
    const s = await getSettings();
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
  }

  function ensureUI() {
    if (containerEl && document.body.contains(containerEl)) return;
    containerEl = document.createElement("div");
    containerEl.id = "ai-chat-local-sync-pill";
    Object.assign(containerEl.style, {
      position: "fixed",
      right: "16px",
      bottom: "16px",
      zIndex: "99999",
      display: "flex",
      alignItems: "center",
      gap: "6px",
      padding: "5px 10px",
      borderRadius: "999px",
      border: "1px solid #2c2c28",
      background: "rgba(17, 17, 16, 0.92)",
      color: "#f4f3ee",
      fontSize: "11.5px",
      fontWeight: "500",
      fontFamily: "Inter, system-ui, -apple-system, sans-serif",
      backdropFilter: "blur(8px)",
      boxShadow: "0 4px 14px rgba(0,0,0,0.4)",
    });

    dotEl = document.createElement("span");
    Object.assign(dotEl.style, {
      width: "7px",
      height: "7px",
      borderRadius: "50%",
      background: "#64748b",
      display: "inline-block",
    });

    mainBtn = document.createElement("button");
    mainBtn.type = "button";
    Object.assign(mainBtn.style, {
      background: "none",
      border: "none",
      color: "inherit",
      fontSize: "11.5px",
      fontWeight: "500",
      cursor: "pointer",
      padding: "1px 2px",
    });

    toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.textContent = "×";
    toggleBtn.title = "Pause syncing this chat";
    Object.assign(toggleBtn.style, {
      background: "none",
      border: "none",
      color: "#94a3b8",
      fontSize: "14px",
      lineHeight: "1",
      cursor: "pointer",
      padding: "0 3px",
      display: "none",
    });

    mainBtn.addEventListener("click", async () => {
      const chatId = getChatId();
      if (chatId === "home") return;
      const enabled = await isChatEnabled(chatId);
      if (!enabled) {
        await setChatEnabled(chatId, getTitle(), true);
        lastPayloadKey = "";
      }
      syncNow(true);
    });

    toggleBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const chatId = getChatId();
      await setChatEnabled(chatId, getTitle(), false);
      updateBadgeState(false, "Sync Off", "#94a3b8", "#64748b");
    });

    containerEl.appendChild(dotEl);
    containerEl.appendChild(mainBtn);
    containerEl.appendChild(toggleBtn);
    document.body.appendChild(containerEl);
  }

  function updateBadgeState(enabled, text, textColor, dotColor) {
    ensureUI();
    mainBtn.textContent = text;
    mainBtn.style.color = textColor;
    dotEl.style.background = dotColor;
    toggleBtn.style.display = enabled ? "inline" : "none";
  }

  function getSource() {
    const h = location.hostname;
    if (h.includes("chatgpt.com") || h.includes("chat.openai.com")) return "chatgpt";
    return "gemini";
  }

  function getChatId() {
    if (getSource() === "chatgpt") {
      const m = location.pathname.match(/\/c\/([a-zA-Z0-9_-]+)/);
      return m ? m[1] : "home";
    }
    const m = location.pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
    return m ? m[1] : "home";
  }

  function getTitle() {
    return (
      (document.title || "AI Chat")
        .replace(/\s*[-–|]\s*Google Gemini$/i, "")
        .replace(/\s*[-–|]\s*Gemini$/i, "")
        .replace(/\s*[-–|]\s*ChatGPT$/i, "")
        .trim() || "AI Chat"
    );
  }

  function isStreaming() {
    return Boolean(
      document.querySelector(
        'button[aria-label*="Stop" i], mat-icon[data-mat-icon-name="stop"], button[data-testid="stop-button"]'
      )
    );
  }

  function tableToMarkdown(tableEl) {
    const rows = Array.from(tableEl.querySelectorAll("tr"));
    if (!rows.length) return "";
    const matrix = rows.map((tr) =>
      Array.from(tr.querySelectorAll("th, td")).map((cell) =>
        (cell.innerText || "").replace(/\s+/g, " ").trim().replace(/\|/g, "\\|")
      )
    );
    const colCount = Math.max(...matrix.map((r) => r.length));
    if (!colCount) return "";
    const pad = (r) => r.concat(Array(colCount - r.length).fill(""));
    const header = pad(matrix[0]);
    const sep = Array(colCount).fill("---");
    const lines = [
      `| ${header.join(" | ")} |`,
      `| ${sep.join(" | ")} |`,
      ...matrix.slice(1).map((r) => `| ${pad(r).join(" | ")} |`),
    ];
    return `\n${lines.join("\n")}\n\n`;
  }

  function nodeToMarkdown(node) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";

    const tag = node.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "button") return "";
    if (
      node.classList?.contains("cdk-visually-hidden") ||
      node.classList?.contains("sr-only") ||
      (node.getAttribute("aria-hidden") === "true" && !node.querySelector("p, pre, code, table, li, .markdown"))
    ) {
      return "";
    }

    if (tag === "table") return tableToMarkdown(node);

    if (tag === "pre") {
      const codeEl = node.querySelector("code");
      const langClass = codeEl?.className?.match(/language-([\w-]+)/)?.[1] || "";
      const codeText = (codeEl || node).innerText || "";
      return `\n\`\`\`${langClass}\n${codeText.trimEnd()}\n\`\`\`\n\n`;
    }
    if (tag === "code" && node.parentElement?.tagName.toLowerCase() !== "pre") {
      return `\`${node.textContent || ""}\``;
    }

    const children = Array.from(node.childNodes).map(nodeToMarkdown).join("");

    switch (tag) {
      case "h1":
        return `\n# ${children.trim()}\n\n`;
      case "h2":
        return `\n## ${children.trim()}\n\n`;
      case "h3":
        return `\n### ${children.trim()}\n\n`;
      case "h4":
        return `\n#### ${children.trim()}\n\n`;
      case "p":
        return `${children.trim()}\n\n`;
      case "br":
        return "\n";
      case "strong":
      case "b":
        return `**${children.trim()}**`;
      case "em":
      case "i":
        return `*${children.trim()}*`;
      case "li":
        return `- ${children.trim()}\n`;
      case "ul":
      case "ol":
        return `\n${children}\n`;
      case "a": {
        const href = node.getAttribute("href");
        return href ? `[${children.trim()}](${href})` : children;
      }
      case "blockquote":
        return (
          children
            .trim()
            .split("\n")
            .map((l) => `> ${l}`)
            .join("\n") + "\n\n"
        );
      default:
        return children;
    }
  }

  async function imageToDataUrl(imgEl) {
    const src = imgEl.currentSrc || imgEl.src || "";
    if (!src) return null;
    if (src.startsWith("data:image/")) return src;
    try {
      const res = await fetch(src, { credentials: "include" });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob.type.startsWith("image/")) return null;
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  async function extractImages(containerEl) {
    const imgs = [];
    const imgEls = Array.from(containerEl.querySelectorAll("img"));
    for (const img of imgEls) {
      const rect = img.getBoundingClientRect();
      if ((rect.width && rect.width < 48) || (rect.height && rect.height < 48)) continue;
      if ((img.src || "").includes("gstatic.com/lamda/images/gemini_sparkle")) continue;
      const dataUrl = await imageToDataUrl(img);
      if (dataUrl) {
        imgs.push({ dataUrl, alt: img.alt || "image" });
      }
    }
    return imgs;
  }

  async function extractTurns() {
    const turns = [];
    const source = getSource();

    if (source === "chatgpt") {
      let nodes = Array.from(
        document.querySelectorAll('[data-message-author-role="user"], [data-message-author-role="assistant"]')
      );
      if (!nodes.length) {
        nodes = Array.from(
          document.querySelectorAll('article[data-testid^="conversation-turn-"], [data-testid^="conversation-turn-"]')
        );
      }
      if (!nodes.length) {
        nodes = Array.from(document.querySelectorAll("main article, [data-message-id]"));
      }
      if (!nodes.length) {
        const blocks = Array.from(document.querySelectorAll(".markdown, .prose, .whitespace-pre-wrap"));
        for (const b of blocks) {
          if (b.closest("form, nav, aside, #prompt-textarea, [contenteditable='true']")) continue;
          if (b.parentElement?.closest(".markdown, .prose, .whitespace-pre-wrap")) continue;
          const isUser =
            b.classList.contains("whitespace-pre-wrap") &&
            !b.classList.contains("markdown") &&
            !b.closest(".markdown");
          let md = (isUser ? b.innerText : nodeToMarkdown(b)).replace(/\n{3,}/g, "\n\n").trim();
          if (!md) md = (b.innerText || "").trim();
          const images = await extractImages(b.parentElement || b);
          if (md || images.length) {
            turns.push({ role: isUser ? "user" : "model", text: md, images });
          }
        }
        return turns;
      }
      for (const el of nodes) {
        const authorAttr =
          el.getAttribute("data-message-author-role") ||
          el.getAttribute("data-turn") ||
          el.querySelector("[data-message-author-role]")?.getAttribute("data-message-author-role") ||
          "";
        let isUser = authorAttr === "user";
        if (!authorAttr) {
          const sr = (el.querySelector(".sr-only, h5, h6")?.textContent || "").toLowerCase();
          isUser = sr.includes("you said");
        }
        const role = isUser ? "user" : "model";
        const body =
          el.querySelector(".markdown, .whitespace-pre-wrap, [data-message-id], .text-message") || el;
        let md = nodeToMarkdown(body)
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        if (!md) {
          md = (body.innerText || "").replace(/^(You said|ChatGPT said):?\s*/i, "").trim();
        }
        const images = await extractImages(el);
        if (md || images.length) {
          turns.push({ role, text: md, images });
        }
      }
      return turns;
    }

    const nodes = document.querySelectorAll(
      "user-query, model-response, [data-test-id='user-query'], [data-test-id='model-response']"
    );

    for (const el of nodes) {
      const tag = el.tagName.toLowerCase();
      const testId = el.getAttribute("data-test-id") || "";
      const isUser = tag === "user-query" || testId === "user-query";
      const role = isUser ? "user" : "model";

      const body =
        el.querySelector(".query-text, .markdown, message-content, .model-response-text") || el;
      let md = nodeToMarkdown(body)
        .replace(/\n{3,}/g, "\n\n")
        .trim();

      if (isUser) {
        md = md.replace(/^You said\s+/i, "").trim();
      }

      const images = await extractImages(el);
      if (md || images.length) {
        turns.push({ role, text: md, images });
      }
    }
    return turns;
  }

  async function syncNow(force = false) {
    const chatId = getChatId();
    if (chatId === "home") {
      updateBadgeState(false, "Open a chat", "#94a3b8", "#64748b");
      return;
    }

    const enabled = await isChatEnabled(chatId);
    if (!enabled) {
      updateBadgeState(false, "Sync Off (click to enable)", "#cbd5e1", "#64748b");
      return;
    }

    if (!force && isStreaming()) {
      scheduleSync();
      return;
    }

    const turns = await extractTurns();
    if (!turns.length) {
      updateBadgeState(true, "0 turns found", "#fde047", "#eab308");
      return;
    }

    const last = turns[turns.length - 1];
    const key = `${chatId}:${turns.length}:${last.text.slice(-120)}:${last.images.length}`;
    if (!force && key === lastPayloadKey) return;

    updateBadgeState(true, "Syncing...", "#fde047", "#eab308");

    chrome.runtime.sendMessage(
      {
        type: "GEMINI_SYNC",
        payload: {
          source: getSource(),
          chatId,
          url: location.href,
          title: getTitle(),
          turns,
        },
      },
      (resp) => {
        if (chrome.runtime.lastError || !resp?.ok) {
          updateBadgeState(true, "Server offline", "#fca5a5", "#ef4444");
          return;
        }
        lastPayloadKey = key;
        const added = resp.data?.added ?? 0;
        updateBadgeState(
          true,
          added > 0 ? `Synced +${added}` : "Synced",
          "#bbf7d0",
          "#22c55e"
        );
      }
    );
  }

  function scheduleSync() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => syncNow(false), DEBOUNCE_MS);
  }

  function getSidebarChats() {
    const source = getSource();
    const currentId = getChatId();
    const seen = new Set();
    const chats = [];

    if (source === "chatgpt") {
      const links = document.querySelectorAll('nav a[href*="/c/"], aside a[href*="/c/"], a[href*="/c/"]');
      for (const a of links) {
        const href = a.getAttribute("href") || "";
        const m = href.match(/\/c\/([a-zA-Z0-9_-]+)/);
        if (!m) continue;
        const chatId = m[1];
        if (seen.has(chatId)) continue;
        seen.add(chatId);
        const title = (a.innerText || a.getAttribute("title") || "Untitled Chat")
          .replace(/\s+/g, " ")
          .trim();
        const fullUrl = new URL(href, location.origin).href;
        chats.push({
          source,
          chatId,
          title: title || chatId,
          url: fullUrl,
          isCurrent: chatId === currentId,
        });
      }
      return chats;
    }

    // Gemini sidebar conversations
    const geminiNodes = document.querySelectorAll(
      'a[href*="/app/"], [data-test-id="conversation"], bard-sidenav a, side-navigation-v2 a'
    );
    for (const el of geminiNodes) {
      const href = el.getAttribute("href") || el.querySelector("a")?.getAttribute("href") || "";
      let chatId = "";
      const m = href.match(/\/app\/([a-zA-Z0-9_-]+)/);
      if (m) {
        chatId = m[1];
      } else {
        const jslog = el.getAttribute("jslog") || "";
        const jm = jslog.match(/c_([a-zA-Z0-9_-]{8,})/);
        if (jm) chatId = jm[1];
      }
      if (!chatId || seen.has(chatId)) continue;
      seen.add(chatId);
      const titleNode = el.querySelector?.(".conversation-title, .gds-label-l, [data-test-id='conversation-title']");
      const title = (titleNode?.innerText || el.innerText || el.getAttribute("aria-label") || "Untitled Chat")
        .replace(/\s+/g, " ")
        .trim();
      const fullUrl = href ? new URL(href, location.origin).href : `${location.origin}/app/${chatId}`;
      chats.push({
        source,
        chatId,
        title: title || chatId,
        url: fullUrl,
        isCurrent: chatId === currentId,
      });
    }
    return chats;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "GET_SIDEBAR_CHATS") {
      sendResponse({
        ok: true,
        source: getSource(),
        currentChatId: getChatId(),
        currentTitle: getTitle(),
        chats: getSidebarChats(),
      });
      return false;
    }
    if (msg?.type === "FORCE_SYNC_FROM_POPUP") {
      lastPayloadKey = "";
      syncNow(true).then(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg?.type === "REFRESH_BADGE") {
      lastPayloadKey = "";
      syncNow(false);
    }
    return false;
  });

  function init() {
    ensureUI();
    const observer = new MutationObserver(() => scheduleSync());
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    // Watch SPA URL navigation between chats
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        lastPayloadKey = "";
        setTimeout(() => syncNow(false), 1200);
      }
    }, 1000);
    setTimeout(() => syncNow(false), 1800);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
