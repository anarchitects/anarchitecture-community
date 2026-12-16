"""Run frozen Cargo tasks for the locally qualified Nx development lane."""

import hashlib
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CORE = "anarchitects-governance-core"
BINDING = CORE + "-napi"
PROJECTS = {CORE: "rust", BINDING: "bindings/napi"}
HOST = "aarch64-apple-darwin"
PIN = tomllib.loads((ROOT / "rust-toolchain.toml").read_text())["toolchain"]["channel"]


def tool_environment():
    # Ignore ambient Cargo config, profiles, compiler wrappers and linker flags.
    # Run outside the checkout so Cargo does not discover ancestor config files.
    binaries = [shutil.which(name) for name in ("cargo", "rustc")]
    if not all(binaries):
        sys.exit(f"Install Rust and Cargo {PIN}")
    paths = [str(Path(binary).parent) for binary in binaries]
    return {
        "HOME": str(Path.home()),
        "PATH": os.pathsep.join([*paths, "/usr/bin", "/bin"]),
        "RUSTUP_HOME": os.environ.get("RUSTUP_HOME", str(Path.home() / ".rustup")),
        "RUSTUP_TOOLCHAIN": PIN,
    }


def fingerprint(env):
    details = []

    def identify(*command):
        return subprocess.check_output(command, cwd="/", env=env, text=True).strip()

    required = {f"release: {PIN}", f"host: {HOST}"}
    for tool in ("rustc", "cargo"):
        version = identify(tool, "-vV")
        if not required.issubset(version.splitlines()):
            sys.exit(f"Expected {tool} {PIN} on {HOST}, found {version}")
        details.append(version)
    details.extend([str(ROOT), env["PATH"], platform.platform(), sys.version])
    for command in (
        ("rustc", "--print", "sysroot"),
        ("cc", "--version"),
        ("ld", "-version_details"),
        ("xcrun", "--sdk", "macosx", "--show-sdk-version"),
    ):
        details.append(identify(*command))
    env["SDKROOT"] = identify("xcrun", "--sdk", "macosx", "--show-sdk-path")
    details.append(env["SDKROOT"])
    return hashlib.sha256("\n".join(details).encode()).hexdigest()


def run(action, crate, env, scratch):
    cargo_home = scratch / "cargo-home"
    cargo_home.mkdir()
    registry = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry"
    local_registry = cargo_home / "registry"
    local_registry.mkdir()
    # Frozen tasks can read the downloaded index and archives concurrently.
    # Cargo extracts sources and manages locks in each invocation's own home.
    for name in ("index", "cache"):
        source = (registry / name).resolve()
        (local_registry / name).symlink_to(source, target_is_directory=True)
    env.update(
        CARGO_HOME=str(cargo_home),
        CARGO_TARGET_DIR=str(scratch / "target"),
        CARGO_ENCODED_RUSTFLAGS=f"--remap-path-prefix={scratch}=/cargo-work",
    )
    command = ["cargo", action, "--frozen", "--manifest-path", str(ROOT / "Cargo.toml")]
    if action == "metadata":
        subprocess.run([*command, "--format-version", "1"], cwd="/", env=env, check=True)
        return
    command += ["--package", crate, "--target", HOST, "--no-default-features"]
    project = ROOT / "packages/governance/core" / PROJECTS[crate]
    if action == "package":
        # Cargo records the Git revision and dirty state. Always execute this target.
        command += ["--allow-dirty"]
    else:
        command += ["--profile", "release" if action == "build" else "test"]
    subprocess.run(command, cwd="/", env=env, check=True)
    if action == "test":
        return
    if action == "package":
        (source,) = (scratch / "target/package").glob("*.crate")
        destination = project / "dist/package" / source.name
    else:
        directory = scratch / "target" / HOST / "release"
        if crate == CORE:
            source = directory / "libanarchitects_governance_core.rlib"
            destination = project / "dist/native" / source.name
        else:
            source = directory / "libanarchitects_governance_core_napi.dylib"
            destination = project / "dist/native/governance-core.node"
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)


if __name__ == "__main__":
    env = tool_environment()
    if sys.argv[1:] == ["fingerprint"]:
        print(fingerprint(env))
    else:
        action, crate = sys.argv[1:]
        if crate not in PROJECTS or action not in ("metadata", "build", "test", "package"):
            sys.exit("Unknown Governance Cargo task")
        fingerprint(env)
        with tempfile.TemporaryDirectory(prefix="governance-cargo-") as directory:
            run(action, crate, env, Path(directory))
