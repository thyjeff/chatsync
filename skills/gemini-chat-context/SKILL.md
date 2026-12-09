---
name: gemini-chat-context
description: Reads synced Gemini and ChatGPT planning/research chats from doc/chats/ with zero missed turns and minimal token usage. Use at the start of a task or whenever the user mentions checking AI chats, latest plans, research notes, or doc/chats/.
---

# AI Chat Context (Zero-Miss, Token-Efficient Reader)

Use this workflow whenever you need context from synced Gemini or ChatGPT chats in `doc/chats/` without missing updates across multiple threads or wasting tokens on full logs.

## 1. Check `INDEX.md` + `UNREAD.md` First
1. Read `doc/chats/INDEX.md` to check the **`Unread`** count and **`Updated`** timestamps across all `chatgpt/` and `gemini/` chats.
   - This immediately tells you if 2+ chats or previous-day threads have unread turns.
   - Ignore chats unrelated to the current task.
2. If any relevant chat has `Unread > 0` (or `doc/chats/UNREAD.md` has new entries), read `doc/chats/UNREAD.md` — it holds every new turn across all synced chats in chronological order since your last check.
3. If `UNREAD.md` is already acknowledged, read `doc/chats/LATEST_TURN.md` or `doc/chats/<source>/<folder>/latest.md`.

## 2. Acknowledge Unread Turns After Reading
Once you have ingested the relevant updates from `UNREAD.md`, reset the unread queue so future checks stay minimal:
```bash
curl -s -X POST http://127.0.0.1:8765/ack -H "Content-Type: application/json" -d '{}'
```

## 3. Drill Down Into Historical Logs (Only If Needed)
If an update references earlier design decisions, equations, or diagrams:
1. Read `doc/chats/<source>/<folder>/meta.json` to scan 1-line turn previews and image paths.
2. Locate exact turn markers in `chat.md`:
   ```bash
   grep -n "<!-- TURN " doc/chats/<source>/<folder>/chat.md
   ```
3. Read **only** the relevant `StartLine`–`EndLine` range (and any linked `images/turn_NNN_img_M.*`).

## 4. If Sync Appears Offline
Check `curl -s http://127.0.0.1:8765/health`. If offline, start `python3 tools/gemini_sync/server.py` as a background daemon (`IsDaemon: true`).
