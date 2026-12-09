#!/usr/bin/env python3
"""Production local receiver for selective, zero-click AI chat syncing (Gemini & ChatGPT).

Features:
  - Per-chat folder: <saveDir>/<slug>_<chatId>/
      - chat.md      (append-only full log with <!-- TURN N --> markers)
      - latest.md    (only the latest user + model turn)
      - meta.json    (turn index, previews, timestamps, image counts)
      - images/      (extracted images saved locally and linked in markdown)
  - Token-saving agent entrypoints:
      - <saveDir>/INDEX.md       (compact overview of synced chats; read this first)
      - <saveDir>/LATEST_TURN.md (latest turn across active synced chats)
  - Runtime config & folder picker API (/config, /browse, /chats, /delete, /open)
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_ROOT = (SCRIPT_DIR.parents[1] / "doc" / "chats") if SCRIPT_DIR.parent.name == "tools" else (SCRIPT_DIR / "chats")
DEFAULT_CONFIG_FILE = SCRIPT_DIR / "config.json"
NO_WIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)

EXT_MAP = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/svg+xml": "svg",
}


def sanitize_slug(name: str, max_len: int = 48) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", name.strip()).strip("-._")
    return (cleaned[:max_len] or "chat").strip("-")


def clean_preview(text: str, max_len: int = 110) -> str:
    one_line = re.sub(r"\s+", " ", text).strip()
    one_line = one_line.replace("|", "\\|")
    return one_line[:max_len] + ("..." if len(one_line) > max_len else "")


def turn_hash(role: str, text: str, image_count: int) -> str:
    payload = f"{role}\n{text.strip()}\nimgs:{image_count}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def save_data_url(data_url: str, dest_dir: Path, stem: str) -> str | None:
    match = re.match(r"^data:(image/[a-zA-Z0-9+.-]+);base64,(.+)$", data_url, re.DOTALL)
    if not match:
        return None
    mime = match.group(1).lower()
    raw_b64 = match.group(2)
    ext = EXT_MAP.get(mime, "png")
    dest_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{stem}.{ext}"
    (dest_dir / filename).write_bytes(base64.b64decode(raw_b64))
    return filename


def pick_folder_dialog(initial_dir: str) -> str | None:
    system = platform.system()
    if system == "Linux" and shutil.which("zenity"):
        res = subprocess.run(
            [
                "zenity",
                "--file-selection",
                "--directory",
                "--title=Choose AI Chat Sync Save Folder",
                f"--filename={initial_dir.rstrip('/')}/",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
        return None
    if system == "Darwin" and shutil.which("osascript"):
        res = subprocess.run(
            ["osascript", "-e", 'POSIX path of (choose folder with prompt "Choose AI Chat Sync Save Folder")'],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
        return None
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        chosen = filedialog.askdirectory(initialdir=initial_dir, title="Choose AI Chat Sync Save Folder")
        root.destroy()
        return chosen or None
    except Exception:
        return None


def open_in_file_manager(target: Path) -> bool:
    try:
        system = platform.system()
        if system == "Linux" and shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        if system == "Darwin":
            subprocess.Popen(["open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        if system == "Windows":
            os.startfile(str(target))  # type: ignore[attr-defined]
            return True
    except Exception:
        pass
    return False


class AppConfig:
    def __init__(self, config_path: Path, cli_dir: Path | None) -> None:
        self.config_path = config_path
        remotes = CloudSyncManager.list_remotes()
        default_remote = remotes[0] if remotes else "gdrive"
        self.data = {
            "saveDir": str((cli_dir or DEFAULT_ROOT).resolve()),
            "configured": cli_dir is not None,
            "presets": [str((cli_dir or DEFAULT_ROOT).resolve())],
            "cloud": {
                "enabled": False,
                "provider": "github",
                "repoUrl": "",
                "remote": default_remote,
                "folder": "AI_Chat_Sync",
                "connected": False,
                "lastSync": "",
                "lastError": "",
            },
            "chatTargets": {},
        }
        if config_path.exists():
            try:
                loaded = json.loads(config_path.read_text(encoding="utf-8"))
                cloud_loaded = loaded.pop("cloud", None)
                self.data.update(loaded)
                if isinstance(cloud_loaded, dict):
                    self.data["cloud"].update(cloud_loaded)
            except Exception:
                pass
        if cli_dir is not None:
            self.set_save_dir(str(cli_dir.resolve()))
        else:
            self._save()

    def _save(self) -> None:
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self.config_path.write_text(json.dumps(self.data, indent=2), encoding="utf-8")

    @property
    def save_dir(self) -> Path:
        return Path(self.data["saveDir"]).expanduser().resolve()

    def set_save_dir(self, new_dir: str) -> dict:
        resolved = str(Path(new_dir).expanduser().resolve())
        Path(resolved).mkdir(parents=True, exist_ok=True)
        presets: list[str] = list(self.data.get("presets") or [])
        if resolved not in presets:
            presets.insert(0, resolved)
        self.data["saveDir"] = resolved
        self.data["configured"] = True
        self.data["presets"] = presets[:8]
        self._save()
        return dict(self.data)

    def remove_preset(self, path: str) -> dict:
        presets: list[str] = [p for p in (self.data.get("presets") or []) if p != path]
        if not presets:
            presets = [self.data["saveDir"]]
        self.data["presets"] = presets
        self._save()
        return dict(self.data)

    def get_target(self, chat_id: str) -> str:
        targets = self.data.get("chatTargets") or {}
        if chat_id in targets:
            return targets[chat_id]
        return "both" if self.data["cloud"].get("enabled") else "local"

    def set_target(self, chat_id: str, target: str) -> str:
        if target not in ("local", "cloud", "both"):
            target = "both"
        self.data.setdefault("chatTargets", {})[chat_id] = target
        self._save()
        return target

    def set_cloud(
        self,
        enabled: bool | None = None,
        provider: str | None = None,
        repo_url: str | None = None,
        remote: str | None = None,
        folder: str | None = None,
    ) -> dict:
        cloud = self.data.setdefault("cloud", {})
        if enabled is not None:
            cloud["enabled"] = bool(enabled)
        if provider in ("github", "gdrive"):
            cloud["provider"] = provider
        if repo_url is not None and repo_url.strip():
            cloud["repoUrl"] = repo_url.strip().rstrip("/")
        if remote is not None and remote.strip():
            cloud["remote"] = remote.strip().rstrip(":")
        if folder is not None:
            cloud["folder"] = folder.strip().strip("/") or "AI_Chat_Sync"
        self._save()
        return dict(cloud)


class CloudSyncManager:
    _auth_proc: subprocess.Popen[str] | None = None
    _auth_lock = threading.Lock()
    _sync_lock = threading.Lock()
    CLOUD_REPO_DIR = Path.home() / ".ai_chat_sync" / "cloud_repo"

    def __init__(self, store: "ChatStore") -> None:
        self.store = store

    @staticmethod
    def list_remotes() -> list[str]:
        if not shutil.which("rclone"):
            return []
        try:
            res = subprocess.run(["rclone", "listremotes"], capture_output=True, text=True, timeout=3, check=False)
            if res.returncode != 0:
                return []
            return [line.strip().rstrip(":") for line in res.stdout.splitlines() if line.strip()]
        except Exception:
            return []

    @staticmethod
    def resolve_git_url(repo_url: str) -> str:
        url = (repo_url or "").strip().rstrip("/")
        if url.endswith(".git"):
            url = url[:-4]
        m = re.match(r"^https?://github\.com/([^/]+/[^/]+)$", url)
        if m:
            ssh_url = f"git@github.com:{m.group(1)}.git"
            test = subprocess.run(["git", "ls-remote", ssh_url], capture_output=True, text=True, timeout=6, check=False)
            if test.returncode == 0:
                return ssh_url
            return f"https://github.com/{m.group(1)}.git"
        return repo_url

    def check_status(self, refresh: bool = False) -> dict:
        remotes = self.list_remotes()
        cloud = self.store.config.data.get("cloud", {})
        provider = cloud.get("provider", "github")
        repo_url = cloud.get("repoUrl", "")
        remote = cloud.get("remote") or (remotes[0] if remotes else "gdrive")
        folder = cloud.get("folder") or "AI_Chat_Sync"
        available = bool(shutil.which("git")) if provider == "github" else bool(shutil.which("rclone"))
        connected = bool(cloud.get("connected", False))
        err = cloud.get("lastError", "")

        if refresh:
            connected = False
            err = ""
            if provider == "github":
                if not shutil.which("git"):
                    err = "git is not installed"
                elif not repo_url:
                    err = "Enter a GitHub repository URL"
                else:
                    try:
                        git_url = self.resolve_git_url(repo_url)
                        res = subprocess.run(["git", "ls-remote", git_url], capture_output=True, text=True, timeout=8, check=False)
                        connected = res.returncode == 0
                        if not connected:
                            err = (res.stderr or res.stdout or "Cannot access GitHub repo").strip().splitlines()[-1]
                    except Exception as exc:
                        err = str(exc)
            else:
                if available and remote in remotes:
                    try:
                        res = subprocess.run(
                            ["rclone", "lsd", f"{remote}:", "--max-depth", "1"],
                            capture_output=True,
                            text=True,
                            timeout=10,
                            check=False,
                        )
                        connected = res.returncode == 0
                        if not connected:
                            raw_err = (res.stderr or res.stdout or "").strip()
                            if "invalid_grant" in raw_err:
                                err = "Google Drive sign-in expired — click Reconnect Drive."
                            else:
                                err = raw_err.splitlines()[-1] if raw_err else "Authentication required"
                    except subprocess.TimeoutExpired:
                        err = "Google Drive check timed out — click Reconnect Drive if needed."
                    except Exception as exc:
                        err = str(exc)
                elif not available:
                    err = "rclone is not installed"
                else:
                    err = f"Remote '{remote}' not configured in rclone"

            cloud["connected"] = connected
            cloud["lastError"] = err
            self.store.config._save()

        return {
            "available": available,
            "provider": provider,
            "repoUrl": repo_url,
            "remotes": remotes,
            "remote": remote,
            "folder": folder,
            "enabled": bool(cloud.get("enabled", False)),
            "connected": connected,
            "lastSync": cloud.get("lastSync", ""),
            "lastError": err,
        }

    def sync_github(self, commit_label: str = "sync chats") -> dict:
        with CloudSyncManager._sync_lock:
            cloud = self.store.config.data.get("cloud", {})
            repo_url = cloud.get("repoUrl", "").strip()
            if not repo_url:
                return {"ok": False, "error": "GitHub repository URL is not set"}

            git_url = self.resolve_git_url(repo_url)
            repo_dir = self.CLOUD_REPO_DIR
            repo_dir.mkdir(parents=True, exist_ok=True)

            try:
                if not (repo_dir / ".git").exists():
                    subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, capture_output=True, check=True)
                    subprocess.run(["git", "remote", "add", "origin", git_url], cwd=repo_dir, capture_output=True, check=True)
                else:
                    subprocess.run(["git", "remote", "set-url", "origin", git_url], cwd=repo_dir, capture_output=True, check=False)

                # Ensure git author is configured locally in staging repo
                name_chk = subprocess.run(["git", "config", "user.name"], cwd=repo_dir, capture_output=True, text=True)
                if not name_chk.stdout.strip():
                    subprocess.run(["git", "config", "user.name", "AI Chat Sync"], cwd=repo_dir, check=False)
                    subprocess.run(["git", "config", "user.email", "sync@local.agent"], cwd=repo_dir, check=False)

                # Sync remote main if it exists
                ls_main = subprocess.run(["git", "ls-remote", "--heads", "origin", "main"], cwd=repo_dir, capture_output=True, text=True, timeout=8)
                has_remote_main = bool(ls_main.stdout.strip())
                if has_remote_main:
                    subprocess.run(["git", "fetch", "origin", "main"], cwd=repo_dir, capture_output=True, timeout=15, check=False)
                    subprocess.run(["git", "checkout", "-B", "main", "origin/main"], cwd=repo_dir, capture_output=True, check=False)

                # Rebuild clean mirror of cloud-targeted chats + INDEX.md + LATEST_TURN.md
                for sub in ("chatgpt", "gemini"):
                    target_sub = repo_dir / sub
                    if target_sub.exists():
                        shutil.rmtree(target_sub, ignore_errors=True)

                chats = [c for c in self.store.list_chats() if c.get("target") in ("cloud", "both")]
                for c in chats:
                    src = Path(c["folderPath"])
                    if src.exists():
                        dest = repo_dir / c["folder"]
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copytree(src, dest, dirs_exist_ok=True)

                for top in ("INDEX.md", "LATEST_TURN.md"):
                    p = self.store.chats_dir / top
                    if p.exists():
                        shutil.copy2(p, repo_dir / top)

                readme = repo_dir / "README.md"
                if not readme.exists():
                    readme.write_text(
                        "# AI Chat Sync\n\nLive-synced ChatGPT & Gemini conversations (`chatgpt/`, `gemini/`, `INDEX.md`, `LATEST_TURN.md`).\n",
                        encoding="utf-8",
                    )

                subprocess.run(["git", "add", "-A"], cwd=repo_dir, capture_output=True, check=True)
                status = subprocess.run(["git", "status", "--porcelain"], cwd=repo_dir, capture_output=True, text=True)
                now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

                if status.stdout.strip():
                    subprocess.run(["git", "commit", "-m", f"{commit_label} ({now})"], cwd=repo_dir, capture_output=True, check=True)
                    push = subprocess.run(["git", "push", "-u", "origin", "main"], cwd=repo_dir, capture_output=True, text=True, timeout=25, check=False)
                    if push.returncode != 0:
                        err = (push.stderr or push.stdout or "git push failed").strip().splitlines()[-1]
                        cloud["connected"] = False
                        cloud["lastError"] = err
                        self.store.config._save()
                        return {"ok": False, "error": err}
                elif not has_remote_main:
                    head_chk = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo_dir, capture_output=True)
                    if head_chk.returncode == 0:
                        subprocess.run(["git", "push", "-u", "origin", "main"], cwd=repo_dir, capture_output=True, timeout=25, check=False)

                cloud["connected"] = True
                cloud["lastSync"] = now
                cloud["lastError"] = ""
                self.store.config._save()
                return {"ok": True, "synced": len(chats), "lastSync": now}
            except Exception as exc:
                cloud["lastError"] = str(exc)
                self.store.config._save()
                return {"ok": False, "error": str(exc)}

    def sync_chat(self, folder_name: str) -> dict:
        cloud = self.store.config.data.get("cloud", {})
        if cloud.get("provider", "github") == "github":
            return self.sync_github(commit_label=f"sync: {folder_name}")

        with CloudSyncManager._sync_lock:
            remote = cloud.get("remote", "gdrive")
            dest_root = cloud.get("folder", "AI_Chat_Sync").strip("/")
            local_chat = self.store.chats_dir / folder_name
            if not local_chat.exists():
                return {"ok": False, "error": "Chat folder missing"}
            try:
                r1 = subprocess.run(
                    ["rclone", "copy", str(local_chat), f"{remote}:{dest_root}/{folder_name}"],
                    capture_output=True,
                    text=True,
                    timeout=45,
                    check=False,
                )
                for top in ("INDEX.md", "LATEST_TURN.md"):
                    p = self.store.chats_dir / top
                    if p.exists():
                        subprocess.run(
                            ["rclone", "copy", str(p), f"{remote}:{dest_root}"],
                            capture_output=True,
                            text=True,
                            timeout=20,
                            check=False,
                        )
                now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                if r1.returncode == 0:
                    cloud["lastSync"] = now
                    cloud["lastError"] = ""
                    self.store.config._save()
                    return {"ok": True, "lastSync": now}
                err = (r1.stderr or r1.stdout or "rclone error").strip().splitlines()[-1]
                cloud["lastError"] = err
                self.store.config._save()
                return {"ok": False, "error": err}
            except Exception as exc:
                cloud["lastError"] = str(exc)
                self.store.config._save()
                return {"ok": False, "error": str(exc)}

    def sync_all(self, chat_id: str | None = None) -> dict:
        cloud = self.store.config.data.get("cloud", {})
        if cloud.get("provider", "github") == "github":
            return self.sync_github(commit_label="sync all chats")

        chats = self.store.list_chats()
        if chat_id:
            chats = [c for c in chats if c["chatId"] == chat_id]
        else:
            chats = [c for c in chats if c.get("target") in ("cloud", "both")]
        if not chats:
            return {"ok": True, "synced": 0, "message": "No chats marked for cloud sync"}
        last_res = {"ok": True}
        synced = 0
        for c in chats:
            res = self.sync_chat(c["folder"])
            if not res.get("ok"):
                return res
            synced += 1
            last_res = res
        return {"ok": True, "synced": synced, "lastSync": last_res.get("lastSync", "")}

    def launch_reconnect(self) -> dict:
        remote = self.store.config.data.get("cloud", {}).get("remote", "gdrive")
        if not shutil.which("rclone"):
            return {"ok": False, "error": "rclone is not installed"}

        with CloudSyncManager._auth_lock:
            if CloudSyncManager._auth_proc and CloudSyncManager._auth_proc.poll() is None:
                CloudSyncManager._auth_proc.terminate()
                try:
                    CloudSyncManager._auth_proc.wait(timeout=2)
                except Exception:
                    CloudSyncManager._auth_proc.kill()
            if shutil.which("fuser"):
                subprocess.run(["fuser", "-k", "53682/tcp"], capture_output=True, check=False)

            proc = subprocess.Popen(
                ["rclone", "authorize", "drive", "--auth-no-open-browser"],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            CloudSyncManager._auth_proc = proc

        auth_url = None
        collected: list[str] = []
        assert proc.stdout is not None
        for _ in range(30):
            line = proc.stdout.readline()
            if not line:
                break
            collected.append(line)
            m = re.search(r"(http://127\.0\.0\.1:53682/auth\S+)", line)
            if m:
                auth_url = m.group(1)
                break

        if not auth_url:
            proc.terminate()
            err = "".join(collected).strip().splitlines()[-1] if collected else "Could not start Google sign-in"
            return {"ok": False, "error": err}

        def wait_for_token() -> None:
            try:
                rest, _ = proc.communicate(timeout=300)
                full_out = "".join(collected) + (rest or "")
                m = re.search(r'(\{[^\n]*"access_token"[^\n]*\})', full_out)
                cloud = self.store.config.data.setdefault("cloud", {})
                if not m:
                    cloud["connected"] = False
                    cloud["lastError"] = "Google sign-in was cancelled or timed out."
                    self.store.config._save()
                    return
                token_json = m.group(1).strip()
                remotes = self.list_remotes()
                if remote in remotes:
                    upd = subprocess.run(
                        ["rclone", "config", "update", remote, "token", token_json],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                else:
                    upd = subprocess.run(
                        ["rclone", "config", "create", remote, "drive", "token", token_json],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                if upd.returncode == 0:
                    cloud["connected"] = True
                    cloud["enabled"] = True
                    cloud["lastError"] = ""
                    self.store.config._save()
                    self.sync_all()
                else:
                    cloud["connected"] = False
                    cloud["lastError"] = (upd.stderr or upd.stdout or "Failed to save Drive token").strip()
                    self.store.config._save()
            except Exception as exc:
                cloud = self.store.config.data.setdefault("cloud", {})
                cloud["connected"] = False
                cloud["lastError"] = str(exc)
                self.store.config._save()

        threading.Thread(target=wait_for_token, daemon=True).start()
        return {"ok": True, "remote": remote, "authUrl": auth_url}


class ChatStore:
    def __init__(self, config: AppConfig) -> None:
        self.config = config

    @property
    def chats_dir(self) -> Path:
        return self.config.save_dir

    @property
    def state_file(self) -> Path:
        return self.chats_dir / ".sync_state.json"

    @property
    def index_file(self) -> Path:
        return self.chats_dir / "INDEX.md"

    @property
    def latest_file(self) -> Path:
        return self.chats_dir / "LATEST_TURN.md"

    @property
    def unread_file(self) -> Path:
        return self.chats_dir / "UNREAD.md"

    def _load_state(self) -> dict:
        if self.state_file.exists():
            try:
                return json.loads(self.state_file.read_text(encoding="utf-8"))
            except Exception:
                return {}
        return {}

    def _save_state(self, state: dict) -> None:
        self.chats_dir.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(json.dumps(state, indent=2), encoding="utf-8")

    def _write_index(self, state: dict) -> None:
        rows = []
        for cid, info in state.items():
            if not info.get("folder"):
                continue
            rows.append((info.get("updatedAt", ""), cid, info))
        rows.sort(key=lambda r: r[0], reverse=True)

        lines = [
            "# Synced AI Chats Index (Gemini & ChatGPT)",
            "",
            "> **Agent Note (Token Saver):** Check `UNREAD.md` first for any missed turns across all chats. Read `<folder>/latest.md` or specific `<!-- TURN N -->` ranges in `chat.md` only when needed. Call `POST /ack` after reading `UNREAD.md`.",
            "",
            "| Source | Title | Folder | Turns | Unread | Updated | Latest Prompt Preview |",
            "| :--- | :--- | :--- | :---: | :---: | :--- | :--- |",
        ]
        for updated, _cid, info in rows:
            source = info.get("source", "gemini")
            title = clean_preview(info.get("title", "Untitled"), 45)
            folder = info["folder"]
            turns = int(info.get("turnCount", 0))
            read_turn = int(info.get("agentReadTurn", 0))
            unread = max(0, turns - read_turn)
            preview = clean_preview(info.get("lastUserPreview", ""), 90)
            lines.append(f"| {source} | {title} | `{folder}/` | {turns} | {unread} | {updated} | {preview} |")

        if not rows:
            lines.append("| — | *(no chats synced yet)* | — | 0 | 0 | — | — |")

        lines.append("")
        self.index_file.write_text("\n".join(lines), encoding="utf-8")

    def ack_unread(self, chat_id: str | None = None) -> dict:
        state = self._load_state()
        acked = 0
        for cid, info in state.items():
            if chat_id and cid != chat_id:
                continue
            turns = int(info.get("turnCount", 0))
            if int(info.get("agentReadTurn", 0)) < turns:
                info["agentReadTurn"] = turns
                acked += 1
        self._save_state(state)
        self._write_index(state)
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if not chat_id:
            self.unread_file.write_text(
                f"# Unread AI Chat Turns\n\n> All synced turns acknowledged by agent at `{now}`.\n",
                encoding="utf-8",
            )
        return {"ok": True, "ackedChats": acked, "ackedAt": now}

    def list_chats(self) -> list[dict]:
        state = self._load_state()
        items = []
        for cid, info in state.items():
            folder = info.get("folder") or ""
            if not folder:
                continue
            folder_path = self.chats_dir / folder
            items.append(
                {
                    "chatId": cid,
                    "source": info.get("source", "gemini"),
                    "title": info.get("title", "Untitled"),
                    "url": info.get("url", ""),
                    "folder": folder,
                    "folderPath": str(folder_path),
                    "latestPath": str(folder_path / "latest.md"),
                    "turnCount": info.get("turnCount", 0),
                    "updatedAt": info.get("updatedAt", ""),
                    "lastUserPreview": info.get("lastUserPreview", ""),
                    "target": self.config.get_target(cid),
                    "exists": folder_path.exists(),
                }
            )
        items.sort(key=lambda x: x["updatedAt"], reverse=True)
        return items

    def delete_chat(self, chat_id: str, delete_files: bool = False) -> dict:
        state = self._load_state()
        info = state.pop(chat_id, None)
        if not info:
            return {"ok": False, "error": "chat not found"}
        self._save_state(state)
        self._write_index(state)
        if delete_files and info.get("folder"):
            target = self.chats_dir / info["folder"]
            if target.exists() and target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
        return {"ok": True, "deleted": chat_id}

    def migrate_platform_folders(self) -> None:
        """Ensure every synced chat lives under <saveDir>/<source>/<slug>_<chatId>/."""
        state = self._load_state()
        changed = False
        for _cid, info in state.items():
            folder = info.get("folder") or ""
            source = sanitize_slug(str(info.get("source") or "gemini").lower(), max_len=16)
            if not folder or "/" in folder:
                continue
            src_path = self.chats_dir / folder
            rel_dest = f"{source}/{folder}"
            dest_path = self.chats_dir / rel_dest
            if src_path.exists() and src_path.is_dir():
                dest_path.parent.mkdir(parents=True, exist_ok=True)
                if not dest_path.exists():
                    shutil.move(str(src_path), str(dest_path))
            info["folder"] = rel_dest
            changed = True
        if changed:
            self._save_state(state)
            self._write_index(state)

    def sync(self, payload: dict) -> dict:
        self.chats_dir.mkdir(parents=True, exist_ok=True)

        source = sanitize_slug(str(payload.get("source") or "gemini").lower(), max_len=16)
        chat_id = sanitize_slug(str(payload.get("chatId") or "default"), max_len=32)
        url = str(payload.get("url") or "")
        title = str(payload.get("title") or f"{source.capitalize()} Chat").strip()
        turns = payload.get("turns") or []

        if not isinstance(turns, list) or not turns:
            return {"ok": True, "added": 0, "reason": "no turns"}

        state = self._load_state()
        chat_state = state.setdefault(
            chat_id,
            {"seen": [], "folder": "", "turnCount": 0, "title": title, "url": url, "source": source},
        )

        existing_folder = chat_state.get("folder")
        if existing_folder and "/" in existing_folder and (self.chats_dir / existing_folder).exists():
            folder_name = existing_folder
        else:
            leaf = f"{sanitize_slug(title)}_{chat_id}"
            folder_name = f"{source}/{leaf}"
            # Migrate old flat folder if present
            if existing_folder and (self.chats_dir / existing_folder).exists() and not (self.chats_dir / folder_name).exists():
                (self.chats_dir / source).mkdir(parents=True, exist_ok=True)
                shutil.move(str(self.chats_dir / existing_folder), str(self.chats_dir / folder_name))
            chat_state["folder"] = folder_name

        chat_dir = self.chats_dir / folder_name
        images_dir = chat_dir / "images"
        chat_file = chat_dir / "chat.md"
        latest_chat_file = chat_dir / "latest.md"
        meta_file = chat_dir / "meta.json"
        chat_dir.mkdir(parents=True, exist_ok=True)

        seen: list[str] = chat_state.get("seen", [])
        seen_set = set(seen)
        turn_num = int(chat_state.get("turnCount", 0))

        meta = {"chatId": chat_id, "source": source, "title": title, "url": url, "turns": []}
        if meta_file.exists():
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
            except Exception:
                pass
        meta["title"] = title
        meta["url"] = url
        meta["source"] = source

        new_entries = []
        last_user_preview = chat_state.get("lastUserPreview", "")
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

        for t in turns:
            role = str(t.get("role") or "unknown").lower()
            text = str(t.get("text") or "").strip()
            imgs = t.get("images") or []
            if not text and not imgs:
                continue

            if role == "user" and text:
                last_user_preview = clean_preview(text, 120)

            h = turn_hash(role, text, len(imgs))
            if h in seen_set:
                continue

            seen_set.add(h)
            seen.append(h)
            turn_num += 1

            saved_img_links = []
            for idx, img in enumerate(imgs, start=1):
                data_url = img.get("dataUrl") or ""
                alt = clean_preview(img.get("alt") or f"image {idx}", 60)
                fname = save_data_url(data_url, images_dir, f"turn_{turn_num:03d}_img_{idx}")
                if fname:
                    saved_img_links.append((alt, f"images/{fname}"))

            new_entries.append((turn_num, role, text, saved_img_links))
            meta.setdefault("turns", []).append(
                {
                    "turn": turn_num,
                    "role": role,
                    "time": now,
                    "preview": clean_preview(text, 120),
                    "images": [link for _, link in saved_img_links],
                }
            )

        if not new_entries:
            return {"ok": True, "added": 0, "folder": folder_name, "turnCount": turn_num}

        is_new_file = not chat_file.exists()
        resp_heading = f"# {source} response"
        with chat_file.open("a", encoding="utf-8") as f:
            if is_new_file:
                f.write(f"> Source: {source}\n> From: {url}\n> Title: {title}\n\n")
            for num, role, text, img_links in new_entries:
                heading = "# you asked" if role == "user" else resp_heading
                f.write(f"<!-- TURN {num} ({role}) -->\n")
                f.write(f"{heading}\n\n_time: {now}_\n\n")
                if text:
                    f.write(f"{text}\n\n")
                for alt, rel_path in img_links:
                    f.write(f"![{alt}]({rel_path})\n\n")
                f.write("---\n\n")

        tail_entries = new_entries[-2:]
        latest_lines = [
            f"> Source: {source}",
            f"> From: {url}",
            f"> Title: {title}",
            f"> Folder: `{chat_dir}/`",
            f"> Synced: {now}",
            "",
        ]
        for num, role, text, img_links in tail_entries:
            heading = "# you asked" if role == "user" else resp_heading
            latest_lines.append(f"<!-- TURN {num} ({role}) -->")
            latest_lines.append(f"{heading}\n")
            if text:
                latest_lines.append(f"{text}\n")
            for alt, rel_path in img_links:
                latest_lines.append(f"![{alt}]({rel_path})\n")
            latest_lines.append("---\n")
        latest_chat_file.write_text("\n".join(latest_lines), encoding="utf-8")

        global_lines = [
            f"> Source: {source}",
            f"> From: {url}",
            f"> Title: {title}",
            f"> Folder: `{folder_name}/`",
            f"> Synced: {now}",
            "> Tip: Check `UNREAD.md` for all missed turns across chats, or `INDEX.md` for historical logs.",
            "",
        ]
        for num, role, text, img_links in tail_entries:
            heading = "# you asked" if role == "user" else resp_heading
            global_lines.append(f"<!-- TURN {num} ({role}) -->")
            global_lines.append(f"{heading}\n")
            if text:
                global_lines.append(f"{text}\n")
            for alt, rel_path in img_links:
                global_lines.append(f"![{alt}]({folder_name}/{rel_path})\n")
            global_lines.append("---\n")
        self.latest_file.write_text("\n".join(global_lines), encoding="utf-8")

        # Append all new turns to UNREAD.md so agents never miss multi-chat or previous-day updates
        is_unread_new = not self.unread_file.exists() or "All synced turns acknowledged" in self.unread_file.read_text(encoding="utf-8")
        with self.unread_file.open("w" if is_unread_new else "a", encoding="utf-8") as uf:
            if is_unread_new:
                uf.write("# Unread AI Chat Turns\n\n> Chronological queue of new turns across all synced chats since the last agent check.\n\n")
            uf.write(f"## [{source}] {title} (`{folder_name}/`)\n\n")
            for num, role, text, img_links in new_entries:
                heading = "### you asked" if role == "user" else f"### {source} response"
                uf.write(f"<!-- TURN {num} ({role}) -->\n{heading} _({now})_\n\n")
                if text:
                    uf.write(f"{text}\n\n")
                for alt, rel_path in img_links:
                    uf.write(f"![{alt}]({folder_name}/{rel_path})\n\n")
                uf.write("---\n\n")

        meta_file.write_text(json.dumps(meta, indent=2), encoding="utf-8")

        chat_state["seen"] = seen[-1000:]
        chat_state["turnCount"] = turn_num
        chat_state["title"] = title
        chat_state["url"] = url
        chat_state["source"] = source
        chat_state["updatedAt"] = now
        chat_state["lastUserPreview"] = last_user_preview
        self._save_state(state)
        self._write_index(state)

        target = self.config.get_target(chat_id)
        cloud_enabled = bool(self.config.data.get("cloud", {}).get("enabled", False))
        if cloud_enabled and target in ("cloud", "both"):
            threading.Thread(
                target=CloudSyncManager(self).sync_chat,
                args=(folder_name,),
                daemon=True,
            ).start()

        return {
            "ok": True,
            "added": len(new_entries),
            "folder": folder_name,
            "turnCount": turn_num,
            "target": target,
        }


def make_handler(store: ChatStore) -> type[BaseHTTPRequestHandler]:
    class SyncHandler(BaseHTTPRequestHandler):
        def _send_json(self, code: int, data: dict) -> None:
            body = json.dumps(data).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8") or "{}")

        def do_OPTIONS(self) -> None:
            self._send_json(204, {})

        def do_GET(self) -> None:
            if self.path == "/health":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "saveDir": str(store.chats_dir),
                        "configured": bool(store.config.data.get("configured", False)),
                        "presets": store.config.data.get("presets", []),
                    },
                )
            elif self.path == "/config":
                self._send_json(200, {"ok": True, **store.config.data})
            elif self.path == "/chats":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "saveDir": str(store.chats_dir),
                        "chats": store.list_chats(),
                    },
                )
            elif self.path.startswith("/cloud/status"):
                refresh = "refresh=1" in self.path
                self._send_json(200, {"ok": True, **CloudSyncManager(store).check_status(refresh=refresh)})
            else:
                self._send_json(404, {"error": "not found"})

        def do_POST(self) -> None:
            try:
                payload = self._read_json()
                if self.path == "/sync":
                    self._send_json(200, store.sync(payload))
                elif self.path == "/config":
                    if payload.get("removePreset"):
                        cfg = store.config.remove_preset(str(payload["removePreset"]))
                    elif payload.get("saveDir"):
                        cfg = store.config.set_save_dir(str(payload["saveDir"]))
                    else:
                        cfg = store.config.data
                    self._send_json(200, {"ok": True, **cfg})
                elif self.path == "/browse":
                    chosen = pick_folder_dialog(str(store.chats_dir))
                    if chosen:
                        self._send_json(200, {"ok": True, "path": chosen})
                    else:
                        self._send_json(200, {"ok": False, "canceled": True})
                elif self.path == "/delete":
                    cid = str(payload.get("chatId") or "")
                    delete_files = bool(payload.get("deleteFiles", False))
                    self._send_json(200, store.delete_chat(cid, delete_files))
                elif self.path == "/open":
                    cid = str(payload.get("chatId") or "")
                    target = store.chats_dir
                    if cid:
                        for c in store.list_chats():
                            if c["chatId"] == cid and Path(c["folderPath"]).exists():
                                target = Path(c["folderPath"])
                                break
                    ok = open_in_file_manager(target)
                    self._send_json(200, {"ok": ok, "path": str(target)})
                elif self.path == "/cloud/config":
                    cloud = store.config.set_cloud(
                        enabled=payload.get("enabled"),
                        provider=payload.get("provider"),
                        repo_url=payload.get("repoUrl"),
                        remote=payload.get("remote"),
                        folder=payload.get("folder"),
                    )
                    if cloud.get("enabled"):
                        threading.Thread(target=CloudSyncManager(store).sync_all, daemon=True).start()
                    self._send_json(200, {"ok": True, "cloud": cloud})
                elif self.path == "/cloud/target":
                    cid = str(payload.get("chatId") or "")
                    tgt = store.config.set_target(cid, str(payload.get("target") or "both"))
                    self._send_json(200, {"ok": True, "chatId": cid, "target": tgt})
                elif self.path == "/cloud/sync":
                    cid = payload.get("chatId")
                    res = CloudSyncManager(store).sync_all(str(cid) if cid else None)
                    self._send_json(200, res)
                elif self.path == "/ack":
                    cid = payload.get("chatId")
                    self._send_json(200, store.ack_unread(str(cid) if cid else None))
                elif self.path == "/cloud/reconnect":
                    res = CloudSyncManager(store).launch_reconnect()
                    self._send_json(200, res)
                else:
                    self._send_json(404, {"error": "not found"})
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})

        def log_message(self, format: str, *args) -> None:
            return

    return SyncHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="AI Chat Zero-Click Local Sync Server")
    parser.add_argument("--host", default=os.environ.get("GEMINI_SYNC_HOST", DEFAULT_HOST))
    parser.add_argument("--port", type=int, default=int(os.environ.get("GEMINI_SYNC_PORT", DEFAULT_PORT)))
    parser.add_argument("--dir", type=Path, default=None)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_FILE)
    args = parser.parse_args()

    env_dir = os.environ.get("GEMINI_SYNC_DIR")
    cli_dir = args.dir or (Path(env_dir) if env_dir else None)

    config = AppConfig(args.config.resolve(), cli_dir)
    store = ChatStore(config)
    store.chats_dir.mkdir(parents=True, exist_ok=True)
    store.migrate_platform_folders()
    threading.Thread(target=CloudSyncManager(store).check_status, kwargs={"refresh": True}, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), make_handler(store))
    print(f"AI Chat Sync server listening on http://{args.host}:{args.port} -> {store.chats_dir}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
