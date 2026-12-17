"""Prepare and rehearse the first Governance Cargo and Rust-backed npm candidates."""

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "tools/governance-cargo"
CORE = "anarchitects-governance-core"
RUST = Path("packages/governance/core/rust")
NAPI = Path("packages/governance/core/bindings/napi")
QUALIFIED_SHA = "38ff78504c96c4f3eb377e4929ba48ae80c28ada"
QUALIFIED_INTEGRITY = "sha512-7erjcav6NP/h3JbG4ZAwitY55bB7C+Mr/MaG6/kTUnt4HSv0f9mEt8Fh8O3MW+1hdF0j2TK9q3CvFTl4IjEyag=="
ENV = {**os.environ, "NX_NO_CLOUD": "true", "NX_DAEMON": "false"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(*args, cwd=ROOT, log=None):
    if log is None:
        return subprocess.check_output(args, cwd=cwd, env=ENV, text=True).strip()
    with log.open("w") as stream:
        subprocess.run(
            args, cwd=cwd, env=ENV, stdout=stream, stderr=subprocess.STDOUT, check=True
        )


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def integrity(path):
    return (
        "sha512-"
        + base64.b64encode(hashlib.sha512(path.read_bytes()).digest()).decode()
    )


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2) + "\n")


def unpack(archive, directory):
    # Both archives use a single package prefix and contain ordinary files.
    with tarfile.open(archive, "r:gz") as tar:
        seen = set()
        for member in tar:
            name = Path(member.name)
            require(
                not name.is_absolute() and ".." not in name.parts and name.parts,
                "Invalid archive path",
            )
            require(member.isfile() or member.isdir(), "Unsupported archive entry")
            require(member.name not in seen, "Duplicate archive entry")
            seen.add(member.name)
        tar.extractall(directory, filter="data")
    (package,) = directory.iterdir()
    require(package.is_dir(), "Expected one package directory")
    return package


def inventory(directory):
    return {
        p.relative_to(directory).as_posix(): digest(p)
        for p in sorted(directory.rglob("*"))
        if p.is_file()
    }


def package_npm(qualified, version, out, scratch):
    require(
        integrity(qualified) == QUALIFIED_INTEGRITY,
        "Input differs from the #807 qualified archive",
    )
    stage = unpack(qualified, scratch / "qualified")
    original = inventory(stage)
    manifest = json.loads((stage / "package.json").read_text())
    require(
        manifest["name"] == "@anarchitects/governance-core"
        and manifest["version"] == "0.4.4"
        and manifest.pop("private") is True,
        "Wrong qualified npm identity",
    )
    require(
        manifest["os"] == ["darwin"] and manifest["cpu"] == ["arm64"],
        "Unexpected binary lane",
    )
    manifest.update(
        version=version,
        engines={"node": "24.24.0"},
        publishConfig={"access": "public", "tag": "next"},
    )
    write_json(stage / "package.json", manifest)
    filename = f"{CORE}-{version}.tgz"
    readme = stage / "README.md"
    _, overview = readme.read_text().split("## Overview", 1)
    readme.write_text(
        f"""# @anarchitects/governance-core

## Installing the {version} release candidate

On macOS arm64 with Node 24.24.0, install the retained archive with
`npm install /path/to/{filename}`. It includes a Node-API 10 addon. The
consumer needs no compiler. Use the named imports in the quick start below.
The example prints `package:api` and `dependency`. To restore the supported
JavaScript package, install `@anarchitects/governance-core@0.4.4`.

## Overview"""
        + overview.replace(
            "npm install @anarchitects/governance-core\n",
            f"npm install /path/to/{filename}\n",
        )
    )
    [result] = json.loads(
        run(
            "npm",
            "pack",
            "--json",
            "--ignore-scripts",
            "--pack-destination",
            out,
            cwd=stage,
        )
    )
    require(result["filename"] == filename, "Unexpected npm pack result")
    archive = out / filename
    package = unpack(archive, scratch / "npm-final")
    files = inventory(package)
    changed = {
        key
        for key in original.keys() | files.keys()
        if original.get(key) != files.get(key)
    }
    require(
        changed == {"package.json", "README.md"},
        "Executable or declaration payload differs from #807",
    )
    require(
        json.loads((package / "package.json").read_text()) == manifest
        and result["integrity"] == integrity(archive),
        "Packed npm metadata mismatch",
    )
    return archive, package


def check_npm_readme(package, candidate, prior, scratch):
    """Run the packed quick start in a clean project for each exact tarball."""
    doc = (package / "README.md").read_text()
    example = (
        doc.split("## Quick Start", 1)[1].split("```ts\n", 1)[1].split("```", 1)[0]
    )
    for label, archive in [("candidate", candidate), ("rollback", prior)]:
        app = scratch / ("example-" + label)
        app.mkdir()
        write_json(app / "package.json", {"private": True, "type": "module"})
        run(
            "npm",
            "install",
            "--no-audit",
            "--no-fund",
            "--ignore-scripts",
            archive,
            cwd=app,
        )
        installed = json.loads((app / "package-lock.json").read_text())["packages"][
            "node_modules/@anarchitects/governance-core"
        ]
        require(
            installed["integrity"] == integrity(archive),
            "README consumer resolved different bytes",
        )
        (app / "example.mts").write_text(example)
        require(
            run("node", "example.mts", cwd=app).splitlines()
            == ["package:api", "dependency"],
            "npm README example output mismatch",
        )


def package_crate(preview, out, scratch):
    source = scratch / "source"
    run("git", "clone", "--quiet", "--local", "--no-checkout", ROOT, source)
    run("git", "checkout", "--quiet", "--detach", preview["source"], cwd=source)
    crate = source / RUST
    version = preview["cargo"]["projectsVersionData"]["governance-core-rust"][
        "newVersion"
    ]
    name = f"{CORE}-{version}"
    # Stage only the distribution metadata. The development manifests stay private.
    manifest = crate / "Cargo.toml"
    original = manifest.read_text()
    parsed = tomllib.loads(original)["package"]
    require(
        (parsed["name"], parsed["version"], parsed["publish"])
        == (CORE, version, False),
        "Unexpected source crate",
    )
    require(
        tomllib.loads((source / NAPI / "Cargo.toml").read_text())["package"]["publish"]
        is False,
        "Binding must be private",
    )
    manifest.write_text(
        original.replace("publish = false", 'publish = ["crates-io"]', 1)
    )
    readme = crate / "README.md"
    before, sample = readme.read_text().split("Use Rust and Cargo", 1)
    _, example = sample.split("```toml", 1)
    readme.write_text(
        before
        + f"""Use Rust and Cargo 1.100.1 on Apple Silicon macOS. Extract the retained
`{name}.crate` beside a fresh Cargo application with
`tar -xzf {name}.crate`. In the application's Cargo.toml use:

```toml"""
        + example.replace(
            'path = "../anarchitecture-community/packages/governance/core/rust"',
            f'path = "../{name}", version = "={version}"',
            1,
        )
    )
    patch = out / "cargo-staging.patch"
    patch.write_bytes(subprocess.check_output(["git", "diff", "--binary"], cwd=source))
    run("git", "apply", "--reverse", "--check", patch, cwd=source)
    run(
        sys.executable,
        source / "tools/governance-cargo/run.py",
        "package",
        CORE,
        cwd=source,
        log=out / "cargo-package.log",
    )
    archive = out / (name + ".crate")
    shutil.copyfile(crate / "dist/package" / archive.name, archive)
    package = unpack(archive, scratch / "cargo-example")
    data = tomllib.loads((package / "Cargo.toml").read_text())
    require(
        package.name == name
        and data["package"]["name"] == CORE
        and data["package"]["version"] == version,
        "Packed crate identity mismatch",
    )
    require(
        data["package"]["publish"] == ["crates-io"]
        and data["package"]["license"] == "Apache-2.0",
        "Packed crate metadata mismatch",
    )
    require(
        json.loads((package / ".cargo_vcs_info.json").read_text())["git"]["sha1"]
        == preview["source"],
        "Cargo provenance mismatch",
    )
    for dep in data["dependencies"].values():
        require(
            dep.get("version")
            and not ({"path", "git", "registry", "registry-index"} & dep.keys()),
            "Expected versioned crates.io dependencies",
        )
    for member in tomllib.loads((package / "Cargo.lock").read_text())["package"]:
        if member["name"] != CORE:
            require(
                member.get("source")
                == "registry+https://github.com/rust-lang/crates.io-index"
                and re.fullmatch(r"[a-f0-9]{64}", member.get("checksum", "")),
                "Unpinned archive dependency",
            )
    app = package.parent / "consumer"
    (app / "src").mkdir(parents=True)
    doc = (package / "README.md").read_text()
    (app / "Cargo.toml").write_text(
        '[package]\nname="consumer"\nversion="0.0.0"\nedition="2024"\n'
        + doc.split("```toml\n", 1)[1].split("```", 1)[0]
    )
    (app / "src/main.rs").write_text(doc.split("```rust\n", 1)[1].split("```", 1)[0])
    output = run("cargo", "run", "--offline", "--quiet", cwd=app)
    require(output == "2 findings", "Unexpected packed README example output")
    return archive, package


def reconcile(artifacts, source, destination):
    """Simulate immutable registry objects. Link complete files atomically without overwriting."""
    destination.mkdir(exist_ok=True)
    missing = []
    for item in artifacts:
        name = item["filename"]
        require(Path(name).name == name, "Invalid receipt filename")
        require(
            digest(source / name) == item["sha256"], "Retained archive digest mismatch"
        )
        target = destination / name
        if target.exists():
            require(
                digest(target) == item["sha256"], "Conflicting existing bytes: " + name
            )
        else:
            missing.append(item)
    written = []
    for item in missing:
        target = destination / item["filename"]
        with tempfile.NamedTemporaryFile(dir=destination) as temp:
            with (source / target.name).open("rb") as f:
                shutil.copyfileobj(f, temp)
            temp.flush()
            require(
                digest(Path(temp.name)) == item["sha256"], "Archive changed during copy"
            )
            try:
                os.link(temp.name, target)
                written.append(target.name)
            except FileExistsError:
                require(
                    digest(target) == item["sha256"], "Concurrent destination mismatch"
                )
    return written


def rehearse(artifacts, out, scratch):
    crate = out / artifacts[0]["filename"]
    npm = out / artifacts[1]["filename"]
    registry = scratch / "local-registry"
    require(
        reconcile(artifacts[:1], out, registry) == [crate.name],
        "First archive write failed",
    )
    require(
        reconcile(artifacts, out, registry) == [npm.name],
        "Partial retry rewrote existing bytes",
    )
    require(
        reconcile(artifacts, out, registry) == [],
        "Lost acknowledgement caused duplicate write",
    )
    (registry / crate.name).write_bytes(b"conflicting fixture")
    try:
        reconcile(artifacts, out, registry)
    except ValueError as exc:
        require(str(exc).startswith("Conflicting existing bytes:"), str(exc))
    else:
        raise ValueError("Conflicting registry bytes were accepted")


def prepare(qualified, prior, out):
    require(run("node", "--version") == "v24.24.0", "Use the qualified Node 24.24.0")
    run(
        "git",
        "diff",
        "--quiet",
        "HEAD",
        "--",
        "packages/governance",
        "nx.json",
        "Cargo.toml",
        "Cargo.lock",
        "rust-toolchain.toml",
        "yarn.lock",
    )
    out.mkdir(parents=True, exist_ok=False)
    run(
        "node",
        TOOLS / "preview-versions.mjs",
        out / "versions.json",
        log=out / "nx-preview.log",
    )
    preview = json.loads((out / "versions.json").read_text())
    require(
        integrity(prior) == preview["rollback"]["integrity"], "Wrong rollback archive"
    )
    inputs = out / "inputs"
    inputs.mkdir()
    shutil.copyfile(qualified, inputs / "qualified-807.tgz")
    shutil.copyfile(prior, inputs / "published-0.4.4.tgz")
    qualified, prior = inputs / "qualified-807.tgz", inputs / "published-0.4.4.tgz"
    # Keep the qualified binary bound to its reviewed implementation. Changes to
    # either product require fresh input evidence before reusing this route.
    run("git", "merge-base", "--is-ancestor", QUALIFIED_SHA, preview["source"])
    run(
        "git",
        "diff",
        "--quiet",
        QUALIFIED_SHA,
        preview["source"],
        "--",
        "packages/governance/core",
    )
    with tempfile.TemporaryDirectory(prefix="governance-preview-") as temp:
        scratch = Path(temp)
        crate, cargo_dir = package_crate(preview, out, scratch)
        npm, npm_dir = package_npm(
            qualified, preview["npmCandidate"]["version"], out, scratch
        )
        artifacts = []
        for archive, package in [(crate, cargo_dir), (npm, npm_dir)]:
            files = inventory(package)
            for license_file in ["LICENSE", "NOTICE"]:
                require(
                    files[license_file] == digest(ROOT / license_file),
                    "Missing or stale " + license_file,
                )
            artifacts.append(
                {
                    "filename": archive.name,
                    "sha256": digest(archive),
                    "integrity": integrity(archive),
                    "files": files,
                }
            )
        check_npm_readme(npm_dir, npm, prior, scratch)
        run(
            "node",
            TOOLS / "qualify-npm-candidate.mjs",
            npm,
            prior,
            log=out / "npm-qualification.log",
        )
        rehearse(artifacts, out, scratch)
    receipt = {
        "source": preview["source"],
        "tree": preview["tree"],
        "versionPreviewSha256": digest(out / "versions.json"),
        "cargoStagingPatchSha256": digest(out / "cargo-staging.patch"),
        "artifacts": artifacts,
        "compatibility": {
            "source": QUALIFIED_SHA,
            "originalIntegrity": QUALIFIED_INTEGRITY,
            "rollbackIntegrity": integrity(prior),
            "qualificationLogSha256": digest(out / "npm-qualification.log"),
        },
        "tools": {
            tool: run(tool, "--version")
            for tool in ["node", "npm", "cargo", "rustc", "yarn"]
        },
        "nx": json.loads((ROOT / "node_modules/nx/package.json").read_text())[
            "version"
        ],
        "platform": run("uname", "-sm"),
        "nodeApi": run("node", "-p", "process.versions.napi"),
        "producerFiles": {
            f: digest(TOOLS / f)
            for f in [
                "release-candidates.py",
                "preview-versions.mjs",
                "cargo-version-actions.cjs",
                "qualify-npm-candidate.mjs",
            ]
        },
        "lockfiles": {
            f: digest(ROOT / f)
            for f in ["Cargo.lock", "yarn.lock", "rust-toolchain.toml"]
        },
        "rehearsal": {
            "crateExample": "2 findings",
            "npmReadmeAndCleanRollback": ["package:api", "dependency"],
            "firstWrite": [crate.name],
            "partialRetry": [npm.name],
            "completedRetry": [],
            "conflict": "rejected",
        },
    }
    write_json(out / "receipt.json", receipt)
    print(out / "receipt.json", digest(out / "receipt.json"))


def prepare_portable(source, out):
    """Derive a qualified successor from the exact #808 archives."""
    parent = digest(source / "receipt.json")
    require(
        parent == "5086a3a14ba066807d78c798c84c39c20baf5ef8ea62e1095029eb907ddd8692",
        "Wrong #808 input receipt",
    )
    receipt = json.loads((source / "receipt.json").read_text())
    crate, npm = receipt["artifacts"]
    require(not out.exists(), "Use a new handoff directory")
    require(
        run("node", "--version") == "v24.24.0"
        and run("uname", "-sm") == "Darwin arm64",
        "Use the qualified native producer lane",
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        scratch = Path(temp)
        bundle = scratch / "bundle"
        (bundle / "inputs").mkdir(parents=True)
        for file, expected in [
            ("versions.json", receipt["versionPreviewSha256"]),
            ("cargo-staging.patch", receipt["cargoStagingPatchSha256"]),
            (crate["filename"], crate["sha256"]),
        ]:
            require(digest(source / file) == expected, "Wrong input: " + file)
            shutil.copyfile(source / file, bundle / file)
        prior = bundle / "inputs/published-0.4.4.tgz"
        shutil.copyfile(source / "inputs" / prior.name, prior)
        require(
            integrity(prior) == receipt["compatibility"]["rollbackIntegrity"],
            "Wrong rollback archive",
        )
        original = source / npm["filename"]
        require(digest(original) == npm["sha256"], "Wrong native input")
        stage = unpack(original, scratch / "original")
        manifest = json.loads((stage / "package.json").read_text())
        for field in ("os", "cpu", "engines"):
            del manifest[field]
        manifest["main"] = manifest["module"] = "./dist/index.js"
        manifest["exports"]["."] = {
            "types": manifest["types"],
            "node-addons": "./host/portable-entry.mjs",
            "default": manifest["main"],
        }
        write_json(stage / "package.json", manifest)
        shutil.copyfile(TOOLS / "portable-entry.mjs", stage / "host/portable-entry.mjs")
        readme = stage / "README.md"
        intro, overview = readme.read_text().split("## Overview", 1)
        title = intro.split("On macOS", 1)[0]
        readme.write_text(
            title
            + f"""Install the retained archive with `npm install /path/to/{npm["filename"]}`.
The package uses the prebuilt addon on macOS arm64 with Node 24.24.0 when
native addons and synchronous ESM loading are enabled. Other Node environments
use the JavaScript implementation. Both expose the same named imports and
declarations and install without a compiler. To roll back, install
`@anarchitects/governance-core@0.4.4`.

## Overview"""
            + overview
        )
        [packed] = json.loads(
            run(
                "npm",
                "pack",
                "--json",
                "--ignore-scripts",
                "--pack-destination",
                bundle,
                cwd=stage,
            )
        )
        require(
            packed["filename"] == npm["filename"], "Portable npm coordinate changed"
        )
        archive = bundle / npm["filename"]
        final = unpack(archive, scratch / "final")
        files = inventory(final)
        changed = {
            p
            for p in files.keys() | npm["files"].keys()
            if files.get(p) != npm["files"].get(p)
        }
        require(
            changed == {"host/portable-entry.mjs", "package.json", "README.md"},
            "Unexpected change to the qualified implementation",
        )
        receipt["portable"] = {
            "parentReceiptSha256": parent,
            "inputNpmSha256": npm["sha256"],
        }
        npm.update(sha256=digest(archive), integrity=integrity(archive), files=files)
        check_npm_readme(final, archive, prior, scratch)
        log = bundle / "npm-qualification.log"
        try:
            run(
                "node",
                TOOLS / "qualify-npm-candidate.mjs",
                archive,
                prior,
                "--portable",
                log=log,
            )
        except subprocess.CalledProcessError:
            print(log.read_text(), file=sys.stderr)
            raise
        receipt["compatibility"]["qualificationLogSha256"] = digest(
            bundle / "npm-qualification.log"
        )
        for file in [
            *receipt["producerFiles"],
            "portable-entry.mjs",
            "verify-portable-entry.mjs",
        ]:
            receipt["producerFiles"][file] = digest(TOOLS / file)
        rehearse(receipt["artifacts"], bundle, scratch)
        write_json(bundle / "receipt.json", receipt)
        bundle.rename(out)
    print(out / "receipt.json", digest(out / "receipt.json"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for command, args in [
        ("prepare", ["qualified", "prior", "out"]),
        ("prepare-portable", ["source", "out"]),
        ("recover-local", ["receipt", "sha256", "directory"]),
    ]:
        sub = commands.add_parser(command)
        for arg in args:
            sub.add_argument(arg)
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(*(Path(p).resolve() for p in [args.qualified, args.prior, args.out]))
    elif args.action == "prepare-portable":
        prepare_portable(Path(args.source).resolve(), Path(args.out).resolve())
    else:
        receipt = Path(args.receipt).resolve()
        require(digest(receipt) == args.sha256, "Receipt digest mismatch")
        print(
            json.dumps(
                reconcile(
                    json.loads(receipt.read_text())["artifacts"],
                    receipt.parent,
                    Path(args.directory).resolve(),
                )
            )
        )
