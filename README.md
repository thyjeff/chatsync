# AI Chat Sync — Gemini & ChatGPT

Selectively auto-syncs **ChatGPT** (`chatgpt.com`) and **Gemini** (`gemini.google.com`) conversations—including **tables** and **images**—into organized local folders (`chatgpt/` & `gemini/`) and optional cloud backups (private GitHub repo or Google Drive via `rclone`), with built-in **Antigravity Skills** so AI coding agents never miss updates across multiple chats or previous days.

---

## Features
- **Separate Platform Folders:** Automatically organizes threads into `<saveDir>/chatgpt/<title>_<chatId>/` and `<saveDir>/gemini/<title>_<chatId>/` (`chat.md`, `latest.md`, `meta.json`, `images/`).
- **Zero-Miss Agent Unread Queue (`UNREAD.md` + `INDEX.md`):**
  - Every new turn across *any* chat appends to `UNREAD.md` and increments the **`Unread`** counter in `INDEX.md`.
  - When your agent runs `/gemini-check`, it reads all unread turns across all threads (even from yesterday) and marks them read via `POST /ack`—never missing context and never reloading full chat histories.
- **Cross-Platform (Windows, macOS, Linux):** Pure Python 3 standard library server with native OS folder picker (`tkinter` on Windows, `osascript` on macOS, `zenity` on Linux).
- **Live Cloud Sync (Optional):** Push synced chats to a **private GitHub repo** (instant, no OAuth rate limits) or **Google Drive** via `rclone`.

---

## Quick Start

### 1. Start the Local Sync Server

**Windows:**
- Double-click `start_server.bat` (or run in PowerShell: `.\start_server.ps1` / `python server.py`).

**macOS / Linux:**
```bash
chmod +x start_server.sh
./start_server.sh
# or: python3 server.py
```

### 2. Load the Chrome / Edge Extension
1. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder inside this repository.
3. Click the **AI Chat Sync** extension icon:
   - Choose your **Save Folder** (use **Browse…** to pick any project directory).
   - Pick whether to **Sync all chats automatically** or **Only selected chats**.

### 3. Install the Agent Skills (Antigravity / Coding Agents)
Copy the included `skills/` folder into your project's `.agents/skills/` (or `~/.agents/skills/` globally):
- `skills/gemini-chat-context/SKILL.md` — automatic token-efficient reader using `INDEX.md`, `UNREAD.md`, and `meta.json`.
- `skills/gemini-check/SKILL.md` — enables the `/gemini-check` slash command to catch all unread updates across chats and acknowledge them (`POST /ack`).

---

## Cloud Sync Options
- **GitHub (Recommended — No Rate Limits):** Create a **private** GitHub repository, paste its URL into the extension's **Cloud** tab, and toggle **Live Sync** ON.
- **Google Drive (`rclone`):** Install [rclone](https://rclone.org/) and configure a `drive` remote (`rclone config`). *(Note: if `rclone`'s shared OAuth client hits Google's `Error 403: rate_limit_exceeded`, create your own free OAuth Client ID in Google Cloud Console or use a private GitHub repo.)*
