"""Scan the shared files the skill lists in Git."""

import json
import os
import shutil
import subprocess
import unicodedata
from pathlib import Path

DECLARATION = "SKILL.inputs.json"
MAX_DECLARATION = 64 * 1024
MAX_FILES = 64
MAX_BYTES = 4 * 1024 * 1024


def parse_inputs(data, root):
    if len(data) > MAX_DECLARATION:
        raise ValueError("Oversized input list")
    names = json.loads(data.decode("utf-8"))
    if not isinstance(names, list) or not 1 <= len(names) <= MAX_FILES:
        raise ValueError("Expected a list of shared files")
    inputs = set()
    for name in names:
        if (not isinstance(name, str) or not name or "\\" in name
                or any(unicodedata.category(c).startswith("C") for c in name)):
            raise ValueError("Invalid input name")
        path = Path(name)
        if (not path.parts or path.is_absolute() or str(path) != name or ".." in path.parts
                or any(part.lower() == ".git" for part in path.parts) or path.is_relative_to(root)
                or path.name.lower() == "skill.md" or name in inputs):
            raise ValueError("Expected unique paths outside the skill")
        inputs.add(name)
    return sorted(inputs)


def tracked_inputs(manifest):
    root = Path(manifest).parent
    declaration = root / DECLARATION
    if (root.is_absolute() or ".." in root.parts or root == Path(".")
            or declaration.resolve() != Path.cwd() / declaration
            or not declaration.is_file() or declaration.stat().st_size > MAX_DECLARATION):
        raise ValueError("Invalid shared input list")
    data = declaration.read_bytes()
    # Compare IDs so a larger committed blob cannot bypass the read limit.
    entry = subprocess.check_output([
        "git", "--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", declaration,
    ], stderr=subprocess.DEVNULL, timeout=15)
    oid = subprocess.check_output(["git", "hash-object", "--stdin"], input=data, timeout=15).strip()
    if not entry.startswith((b"100644 blob " + oid + b"\t", b"100755 blob " + oid + b"\t")):
        raise ValueError("Input list differs from the committed file")
    names = parse_inputs(data, root)
    # Literal pathspecs and an exact match rule out links, directories, Git
    # pathspec magic, untracked files and children of submodules.
    tree = subprocess.check_output([
        "git", "--literal-pathspecs", "ls-tree", "-lz", "HEAD", "--", *names,
    ], stderr=subprocess.DEVNULL, timeout=30)
    files = {}
    total = 0
    for entry in filter(None, tree.split(b"\0")):
        metadata, name = entry.split(b"\t", 1)
        mode, kind, oid, size = metadata.split()
        if mode not in (b"100644", b"100755") or kind != b"blob":
            raise ValueError("Expected a regular file")
        total += int(size)
        files[os.fsdecode(name)] = (oid, mode)
    if sorted(files) != names or total > MAX_BYTES:
        raise ValueError("Missing or oversized input")
    return tree, files


def project_skill(manifest, temp):
    root = Path(manifest).parent
    _, files = tracked_inputs(manifest)
    # Keep the same skill path. Give each scan its own copy.
    copy = Path(temp) / root
    if any(path.is_symlink() for path in root.rglob("*")):
        raise ValueError("Linked skill input")
    shutil.copytree(root, copy, symlinks=True)
    shared = copy / "shared-inputs"
    shared.mkdir()
    expected = set()
    # Keep paths stable when the list changes or two files share a name.
    for name, (oid, mode) in files.items():
        dest = shared / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as stream:
            subprocess.run(["git", "cat-file", "blob", oid], stdout=stream,
                           stderr=subprocess.DEVNULL, check=True, timeout=15)
        if mode == b"100755":
            dest.chmod(0o700)
        expected.add(str(dest.relative_to(copy)))
    return expected
