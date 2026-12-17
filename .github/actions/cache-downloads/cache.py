"""Cache verified downloads. Never restore an executable installation."""

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode, urljoin
from urllib.request import Request, urlopen
from zipfile import ZIP_STORED, ZipFile

# Import only from the repository that supplied this action in isolated mode.
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from scanner_wheels import locked_wheels

SERVICE = "/twirp/github.actions.results.api.v1.CacheService/"
FORMAT = hashlib.sha256(b"socket-workflows-downloads-v1").hexdigest()
MAX_BYTES = 512 * 1024 * 1024


def rpc(method, body):
    base = os.environ["ACTIONS_RESULTS_URL"]
    token = os.environ["ACTIONS_RUNTIME_TOKEN"]
    request = Request(
        urljoin(base, SERVICE + method), json.dumps(body).encode(),
        {"Content-Type": "application/json"},
    )
    # The runtime token belongs only on the original service request.
    request.add_unredirected_header("Authorization", "Bearer " + token)
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def restore(entry, blob, limit=MAX_BYTES):
    reply = rpc("GetCacheEntryDownloadURL", entry)
    if not reply.get("ok"):
        return False
    matched = reply.get("matched_key", reply.get("matchedKey"))
    if matched != entry["key"]:
        return False
    url = reply.get("signed_download_url") or reply["signedDownloadUrl"]
    with urlopen(url, timeout=30) as src, blob.open("wb") as dest:
        size = 0
        while chunk := src.read(1024 * 1024):
            size += len(chunk)
            if size > limit:
                raise ValueError("cache entry exceeds size limit")
            dest.write(chunk)
    return True


def save(entry, blob):
    size = blob.stat().st_size
    if size > MAX_BYTES:
        return
    reply = rpc("CreateCacheEntry", entry)
    if not reply.get("ok"):
        return
    with blob.open("rb") as data:
        url = reply.get("signed_upload_url") or reply["signedUploadUrl"]
        request = Request(url, data, {
            "Content-Type": "application/octet-stream",
            "Content-Length": str(size),
            "x-ms-blob-type": "BlockBlob",
        }, method="PUT")
        with urlopen(request, timeout=30):
            pass
    reply = rpc("FinalizeCacheEntryUpload", {**entry, "size_bytes": str(size)})
    if not reply.get("ok"):
        raise ValueError("cache upload was not finalized")


class AuditCache:
    """Only default-branch pushes can supply trusted audit data."""

    def __init__(self):
        self.repo = os.getenv("GITHUB_REPOSITORY_ID", "")
        self.access = os.getenv("ACTIONS_CACHE_MODE", "").strip().lower()
        branch = os.getenv("DEFAULT_BRANCH", "")
        self.ref = "refs/heads/" + branch
        event = os.getenv("GITHUB_EVENT_NAME")
        self.push = bool(branch and event == "push" and os.getenv("GITHUB_REF") == self.ref)
        self.reader = (branch and event in {"pull_request", "merge_group"}
                       and os.getenv("AUDIT_BASE_REF", "").removeprefix("refs/heads/") == branch)

    def available(self):
        return ((self.push or self.reader) and self.repo.isdecimal() and self.access != "none"
                and all(os.getenv(k) for k in ("ACTIONS_RESULTS_URL", "ACTIONS_RUNTIME_TOKEN")))

    def trusted_version(self, key):
        # A PR can shadow a default-branch key. Get the expected content hash
        # from GitHub's ref-specific listing before accepting any cached bytes.
        repo = os.environ["GITHUB_REPOSITORY"]
        query = urlencode({"ref": self.ref, "key": key})
        result = subprocess.check_output(
            ["gh", "api", f"repos/{repo}/actions/caches?{query}"],
            stderr=subprocess.DEVNULL, timeout=8,
        )
        for item in json.loads(result)["actions_caches"]:
            if (item["ref"] == self.ref and item["key"] == key
                    and re.fullmatch(r"[0-9a-f]{64}", item["version"])):
                return item["version"]
        return None

    def transfer(self, name, limit, data=None):
        if not self.available():
            return None
        identity = f"socket-audit-v2:{self.repo}:{name}".encode()
        key = hashlib.sha256(identity).hexdigest()
        try:
            with tempfile.TemporaryDirectory(dir=os.environ["RUNNER_TEMP"]) as work:
                blob = Path(work) / "record"
                if data is None and self.access != "write-only":
                    version = self.trusted_version(key)
                    if version and restore({"key": key, "version": version}, blob, limit):
                        if digest(blob) == version:
                            return blob.read_bytes()
                elif self.push and self.access != "read" and data is not None and len(data) <= limit:
                    blob.write_bytes(data)
                    save({"key": key, "version": hashlib.sha256(data).hexdigest()}, blob)
        except Exception as error:
            print(f"Audit cache unavailable ({type(error).__name__}).")
        return None


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def archive_download(mode, temp, tool, name, checksum):
    if not re.fullmatch(r"[0-9a-f]{64}", checksum):
        raise ValueError("invalid archive checksum")
    if tool == "node" and not re.fullmatch(r"node-v26\.\d+\.\d+-linux-x64\.tar\.xz", name):
        raise ValueError("invalid Node archive name")
    entry = {"key": name + "-" + checksum, "version": FORMAT}
    archive = temp / name
    if mode == "save":
        if archive.is_file() and digest(archive) == checksum:
            save(entry, archive)
    else:
        with tempfile.TemporaryDirectory(dir=temp) as work:
            blob = Path(work) / name
            if restore(entry, blob) and digest(blob) == checksum:
                blob.replace(archive)
                (temp / (tool + "-hit")).touch()
                print(f"Restored the verified {tool} archive.")


def copy_verified(src, dest, expected):
    checksum = hashlib.sha256()
    while chunk := src.read(1024 * 1024):
        checksum.update(chunk)
        dest.write(chunk)
    return checksum.hexdigest() == expected


def unpack_wheels(blob, dest, hashes):
    with ZipFile(blob) as bundle:
        members = bundle.infolist()
        if (len(members) != len(hashes)
                or {member.filename for member in members} != hashes.keys()
                or sum(member.file_size for member in members) > MAX_BYTES):
            return False
        for member in members:
            if member.compress_type != ZIP_STORED:
                return False
            with bundle.open(member) as src, (dest / member.filename).open("xb") as out:
                if not copy_verified(src, out, hashes[member.filename]):
                    return False
    return True


def wheels(mode, temp, group, tools):
    locks = Path(os.environ["WORKFLOW_TOOLS"]) / ".config/security-tools"
    hashes = {}
    for tool in tools:
        for filename, wheel in locked_wheels(locks, tool).items():
            if hashes.setdefault(filename, wheel.checksum) != wheel.checksum:
                raise ValueError("conflicting scanner wheel hashes")
    manifest = json.dumps(sorted(hashes.items())).encode()
    pin = hashlib.sha256(manifest).hexdigest()
    entry = {"key": "socket-linux-x64-cp312-" + pin, "version": FORMAT}
    dest = temp / group
    with tempfile.TemporaryDirectory(dir=temp) as work:
        work = Path(work)
        blob = work / "wheels.zip"
        if mode == "restore":
            partial = work / "wheels"
            partial.mkdir()
            if restore(entry, blob) and unpack_wheels(blob, partial, hashes):
                partial.rename(dest)
                (temp / (group + "-hit")).touch()
                print(f"Restored verified {group}.")
        else:
            if {file.name for file in dest.iterdir()} != hashes.keys():
                return
            with ZipFile(blob, "w", ZIP_STORED) as bundle:
                for filename, checksum in hashes.items():
                    with (dest / filename).open("rb") as src, bundle.open(filename, "w") as out:
                        if not copy_verified(src, out, checksum):
                            return
            save(entry, blob)


def main():
    audit = AuditCache()
    mode = os.environ["INPUT_MODE"]
    if mode == "select-skills":
        import runpy
        tools = Path(os.environ["WORKFLOW_TOOLS"])
        os.chdir(Path(os.environ["GITHUB_WORKSPACE"]) / "target")
        selector = runpy.run_path(str(tools / "scripts/skillspector/select-skills.py"))
        selector["main"](Path(os.environ["RUNNER_TEMP"]) / "skill-files", audit)
        return
    if mode == "save-coverage":
        proof = os.environ["SKILL_RECEIPT"]
        if re.fullmatch(r"[0-9a-f]{64}-[0-9a-f]{40}", proof):
            commit = os.getenv("GITHUB_SHA", "")
            if re.fullmatch(r"[0-9a-f]{40}", commit):
                audit.transfer(f"skill:{commit}:{proof}", 1, b"1")
        return
    if mode not in {"restore", "save"}:
        raise ValueError("expected restore or save")
    if not all(os.getenv(k) for k in ("ACTIONS_RESULTS_URL",
                                      "ACTIONS_RUNTIME_TOKEN")):
        print("GitHub cache is unavailable. Using upstream downloads.")
        return
    # Match the cache operations allowed by the runner for this job.
    access = audit.access
    denied = {"save": {"none", "read"}, "restore": {"none", "write-only"}}
    temp = Path(os.environ["RUNNER_TEMP"])
    entries = []
    if os.getenv("NODE_ARCHIVE"):
        entries.append(("node-hit", archive_download, (
            "node", os.environ["NODE_ARCHIVE"], os.environ["NODE_SHA256"])))
    linters = os.getenv("LINTERS", "").split()
    if os.getenv("ZIZMOR_SHA256"):
        entries.append(("zizmor-hit", archive_download, (
            "zizmor", "zizmor.tar.gz", os.environ["ZIZMOR_SHA256"])))
    # A pin alone cannot prove the archive was available. On a miss, restore
    # the same fallback wheel set that a previous offline run saved.
    bulk = (temp / "zizmor-hit").is_file() or os.getenv("ZIZMOR_READY") == "true"
    if bulk and "zizmor" in linters:
        linters.remove("zizmor")
    if linters:
        entries.append(("linter-wheels-hit", wheels, ("linter-wheels", linters)))
    if os.getenv("SKILLSPECTOR") == "true":
        entries.append(("skill-wheels-hit", wheels, ("skill-wheels", ["skillspector"])))

    online = "jactionlint" in linters and os.getenv("ONLINE") == "true"
    downloads = entries.copy()
    if online and audit.available() and (audit.reader if mode == "restore" else audit.push):
        from action_manifests import manifests
        entries.append(("manifests-hit", manifests, (audit,)))

    def missing(items):
        return [(handler, args) for marker, handler, args in items
                if not (temp / marker).exists()]

    with ThreadPoolExecutor(max_workers=3) as pool:
        tasks = []
        if access not in denied[mode]:
            tasks = [pool.submit(handler, mode, temp, *args) for handler, args in missing(entries)]
        for task in tasks:
            try:
                task.result()
            except Exception as error:
                # A signed URL may appear in exceptions. Log only the type.
                print(f"GitHub cache {mode} skipped ({type(error).__name__}).")

    output = os.getenv("GITHUB_OUTPUT")
    if mode == "restore" and output and access not in denied["save"]:
        if missing(downloads) or (online and audit.push):
            with open(output, "a") as stream:
                print("save=true", file=stream)


if __name__ == "__main__":
    main()
