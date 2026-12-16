"""Reuse only jactionlint's public, commit-pinned action files."""

import hashlib
import json
import re
import time
from datetime import datetime, timezone

# jactionlint 2.7.0 expires public visibility checks after five minutes.
WINDOW = 300
MAX_BYTES = 4 * 1024 * 1024
MANIFEST = re.compile(
    r"https://api\.github\.com/repos/[\w.-]+/[\w.-]+/contents/"
    r"(?:[\w.-]+/)*action\.ya?ml\?ref=[a-f0-9]{40}", re.ASCII
)


def shareable(name, entry, now):
    url = entry["url"]
    if entry["status"] != 200 or not MANIFEST.fullmatch(url):
        return False
    # Never promote a token-specific answer to the public slot.
    key = hashlib.sha256(("api.github.com|shared\0" + url).encode()).hexdigest()
    if name != key[:32] + ".json":
        return False
    confirmed = datetime.fromisoformat(entry["shared"])
    return 0 <= (now - confirmed).total_seconds() < WINDOW


def manifests(mode, temp, audit):
    directory = temp / "policy-cache" / "jactionlint"
    now = datetime.now(timezone.utc)
    # Actions cache keys are immutable. Rotate with the visibility window.
    key = f"jactionlint:{int(time.time()) // WINDOW}"
    if mode == "restore":
        data = audit.transfer(key, MAX_BYTES)
        if not data:
            return
        directory.mkdir(parents=True, exist_ok=True)
        for name, entry in json.loads(data).items():
            if shareable(name, entry, now):
                (directory / name).write_text(json.dumps(entry))
        (temp / "manifests-hit").touch()
        return

    entries = {}
    size = 0
    for file in directory.glob("*.json"):
        if not file.is_file() or file.is_symlink() or file.stat().st_size > MAX_BYTES:
            continue
        raw = file.read_bytes()
        try:
            entry = json.loads(raw)
            if not shareable(file.name, entry, now):
                continue
        except (KeyError, ValueError, TypeError):
            continue
        size += len(raw)
        if size > MAX_BYTES:
            break
        entries[file.name] = entry
    if entries:
        audit.transfer(key, MAX_BYTES, json.dumps(entries, separators=(",", ":")).encode())
