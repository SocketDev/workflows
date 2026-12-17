"""Read scanner wheel locks and install native linters from verified wheels."""

import hashlib
import re
import shutil
import sys
import tempfile
from email.parser import BytesParser
from pathlib import Path
from typing import NamedTuple
from zipfile import ZipFile

LINTERS = {"jactionlint", "zizmor"}
LOCK = re.compile(
    r"([A-Za-z0-9._-]+)==([0-9]+(?:\.[0-9]+)*(?:\.post[0-9]+)?) "
    r"--hash=sha256:([a-f0-9]{64}) # "
    r"(https://files\.pythonhosted\.org/packages/(?:[a-zA-Z0-9_-]+/)*([a-zA-Z0-9_.+-]+\.whl))"
)


class Wheel(NamedTuple):
    name: str
    version: str
    checksum: str
    url: str


def locked_wheels(locks, tool):
    if tool not in LINTERS and tool != "skillspector":
        raise ValueError("unknown scanner")
    result = {}
    for line in (locks / (tool + ".txt")).read_text().splitlines():
        match = LOCK.fullmatch(line)
        if not match:
            raise ValueError("invalid scanner wheel lock")
        name, version, checksum, url, filename = match.groups()
        parts = filename.split("-")
        if (len(parts) not in (5, 6) or parts[0].replace("_", "-") != name
                or parts[1] != version):
            raise ValueError("wheel filename does not match its pin")
        if filename in result:
            raise ValueError("duplicate wheel filename")
        result[filename] = Wheel(name, version, checksum, url)
    if not result:
        raise ValueError("empty scanner wheel lock")
    return result


def extract_linter(wheel, destination, tool, version, checksum):
    with wheel.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != checksum:
            raise ValueError(f"{tool} wheel checksum mismatch")
        stream.seek(0)
        with ZipFile(stream) as bundle:
            member = ("jactionlint/bin/jactionlint" if tool == "jactionlint"
                      else f"zizmor-{version}.data/scripts/zizmor")
            metadata = f"{tool}-{version}.dist-info/METADATA"
            members = bundle.namelist()
            if member not in members or metadata not in members:
                return False
            info = BytesParser().parsebytes(bundle.read(metadata))
            if (info["Name"] != tool or info["Version"] != version
                    or info.get_all("Requires-Dist")):
                return False
            with bundle.open(member) as src:
                magic = src.read(4)
                if magic != b"\x7fELF":
                    return False
                with destination.open("xb") as out:
                    out.write(magic)
                    shutil.copyfileobj(src, out, 1024 * 1024)
    destination.chmod(0o755)
    return True


def install_native(locks, wheels, bindir, tools):
    # Publish the binaries together, after every wheel passes verification.
    bindir.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=bindir.parent) as work:
        stage = Path(work) / "bin"
        stage.mkdir()
        for tool in tools:
            if tool not in LINTERS:
                raise ValueError("expected a workflow linter")
            pins = locked_wheels(locks, tool)
            if len(pins) != 1:
                return False
            filename, pin = next(iter(pins.items()))
            if pin.name != tool or not extract_linter(
                wheels / filename, stage / tool, tool, pin.version, pin.checksum
            ):
                return False
        stage.rename(bindir)
        return True


if __name__ == "__main__":
    if sys.argv[1] == "--archive":
        # A native linter ships as one already compressed, hash-pinned wheel.
        tool = sys.argv[2]
        wheels = locked_wheels(Path(".config/security-tools"), tool)
        # Only mirror the scanner. pip still installs any locked dependencies.
        primary = [wheel for wheel in wheels.values() if wheel.name == tool]
        if tool not in LINTERS or len(primary) != 1:
            raise ValueError("expected one locked linter wheel")
        print(primary[0].checksum, primary[0].url)
        sys.exit(0)
    if sys.argv[1] == "--urls":
        for tool in sys.argv[2:]:
            for wheel in locked_wheels(Path(".config/security-tools"), tool).values():
                print(wheel.url)
        sys.exit(0)
    wheel_dir, bin_dir, *linters = sys.argv[1:]
    # Exit 3 selects the standard installer. Verification errors fail the job.
    sys.exit(0 if install_native(Path(".config/security-tools"), Path(wheel_dir),
                                 Path(bin_dir), linters) else 3)
