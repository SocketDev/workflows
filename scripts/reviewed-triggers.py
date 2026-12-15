"""Scope trigger exceptions to the reviewed file contents."""

import hashlib
import os
import sys
from pathlib import Path

# SHA-256 of repository + NUL + workflow path maps to the file's SHA-256.
# Review the entry again if the workflow .yml path or contents change.
REVIEWED = {
    "6730c5a7c6ed188d2dd8f5a6847d3e48afd8567085b30460100bfc8418b1751f":
        "1f848a163783b3f9cafa7c5d4bc8e821a977c495c37d4964b99e69d4ec8791ff",
    "475875a8297edfc1fdd941b0e2dae37abd592477945476a89d775a90dee29328":
        "fdc87ea361df32cb23e854abf00b3b1642813a86c415878c46381bd18e85afd2",
    "6a5fb5da63096cfe6238ec667675c6513a82c8814b9e62581c21f7e190f67d2d":
        "b8f5fee3e34b5c90cd30a766faf74635dd04665a191ceef0e7d3bc9d9ab1d1cf",
}


def partition(inputs: Path, reviewed_files=REVIEWED) -> None:
    prefix = os.fsencode(os.environ["GITHUB_REPOSITORY"]) + b"\0"
    regular = bytearray()
    reviewed = bytearray()
    for raw in inputs.read_bytes().split(b"\0"):
        if not raw:
            continue
        path = Path(os.fsdecode(raw))
        expected = reviewed_files.get(hashlib.sha256(prefix + raw).hexdigest())
        approved = (
            expected
            and not path.is_symlink()
            and hashlib.sha256(path.read_bytes()).hexdigest() == expected
        )
        (reviewed if approved else regular).extend(raw + b"\0")
    inputs.with_suffix(".reviewed").write_bytes(reviewed)
    inputs.write_bytes(regular)


if __name__ == "__main__":
    partition(Path(sys.argv[1]))
