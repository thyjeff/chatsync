---
name: gemini-check
description: Checks all unread Gemini & ChatGPT chat updates in doc/chats/ with zero missed turns and minimal tokens. Triggered via /gemini-check or when asked to check latest or missed AI chats.
---

# /gemini-check — Zero-Miss AI Chat Update Check

When invoked via `/gemini-check`:

1. **Read `doc/chats/INDEX.md`** to inspect **`Unread`** counts and **`Updated`** timestamps across both `chatgpt/` and `gemini/` threads (catching any multi-chat or previous-day updates).
2. **Read `doc/chats/UNREAD.md`** to get every unreviewed turn across all synced chats since the last check.
   - If `UNREAD.md` has no pending turns, read `doc/chats/LATEST_TURN.md` (or `<matching-folder>/latest.md` if the user passed a topic like `/gemini-check ros2`).
3. **Summarize concisely** (grouped by chat title & platform):
   - Which chats had unread updates (`Title`, `Source`, `Updated`)
   - Key decisions, questions, or action items from each unread thread
   - Ask if the user wants to act on them or inspect earlier turns via `meta.json` / `chat.md`.
4. **Acknowledge read turns** so the next `/gemini-check` only shows new updates:
   ```bash
   curl -s -X POST http://127.0.0.1:8765/ack -H "Content-Type: application/json" -d '{}'
   ```
5. **If the sync server is offline**, check `curl -s http://127.0.0.1:8765/health` and start `python3 tools/gemini_sync/server.py` (`IsDaemon: true`).
