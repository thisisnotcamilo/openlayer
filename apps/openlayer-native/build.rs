use std::path::Path;
use std::process::Command;

/// Compiles the contract hash the API serves into the app, and refuses to build when the generated
/// file no longer matches the contract, the same `--check` the API image build runs. Without the
/// check, an app and a server built from different contracts could report the same hash.
fn compile_contract_hash() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let contract = repo.join("contracts/openlayer-api-contract");
    // The hash covers the contract, the schemas it imports, and the library versions that render it.
    for input in [
        contract.join("src"),
        contract.join("scripts"),
        repo.join("packages/db/src"),
        repo.join("packages/schemas/src"),
        contract.join("package.json"),
        repo.join("packages/db/package.json"),
        repo.join("packages/schemas/package.json"),
        repo.join("bun.lock"),
    ] {
        println!("cargo:rerun-if-changed={}", input.display());
    }

    let check = Command::new("bun")
        .args(["scripts/generate-contract-hash.ts", "--check"])
        .current_dir(&contract)
        .output()
        .unwrap_or_else(|error| {
            panic!(
                "could not run bun ({error}). bun is required to build openlayer-native; it checks the API contract hash. Install bun from https://bun.sh, run `bun install` at the repo root, and retry."
            )
        });
    if !check.status.success() {
        let output = format!(
            "{}{}",
            String::from_utf8_lossy(&check.stdout),
            String::from_utf8_lossy(&check.stderr)
        );
        let hint = if output.contains("Cannot find package")
            || output.contains("Cannot find module")
        {
            "\nA package the contract hash needs is missing. Run `bun install` at the repo root and retry."
        } else {
            ""
        };
        panic!("{output}{hint}");
    }

    let generated = std::fs::read_to_string(contract.join("src/contract-hash.generated.ts"))
        .expect("contract-hash.generated.ts is readable");
    let hash = generated
        .split("CONTRACT_HASH = '")
        .nth(1)
        .and_then(|rest| rest.split('\'').next())
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .expect("contract-hash.generated.ts declares CONTRACT_HASH as 64 hex digits");
    println!("cargo:rustc-env=OPENLAYER_CONTRACT_HASH={hash}");
}

/// tauri.conf.json bundles `bin/openlayerd`, which only the tauri beforeBuildCommand and
/// `build:daemon` write. A dev, check or test build gets an empty placeholder so a fresh checkout
/// compiles; a release build refuses a missing or empty daemon so a placeholder never ships.
fn ensure_bundled_daemon(release: bool) {
    let daemon = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin/openlayerd");
    println!("cargo:rerun-if-changed={}", daemon.display());
    let size = std::fs::metadata(&daemon)
        .map(|metadata| metadata.len())
        .ok();
    match (release, size) {
        (true, Some(size)) if size > 0 => {}
        (true, _) => panic!(
            "{} is missing or empty. A release build must bundle a real daemon; build it with `bun run tauri build`, whose beforeBuildCommand installs it.",
            daemon.display()
        ),
        (false, None) => std::fs::write(&daemon, b"").expect("bin/openlayerd placeholder is writable"),
        (false, Some(_)) => {}
    }
}

fn main() {
    compile_contract_hash();

    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    ensure_bundled_daemon(release);

    // debug_assertions can be switched on in the release profile (CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS
    // or RUSTFLAGS), which defeats the compile_error in lib.rs. PROFILE is "release" for every profile
    // that inherits from release, whatever its flags.
    if std::env::var_os("CARGO_FEATURE_E2E").is_some() && release {
        panic!("the e2e feature must never ship in a release build");
    }

    // `tauri dev`, the devstack and the e2e build compile the debug profile, and only they may share
    // the dev build's local state. debug_assertions cannot decide it, for the reason above.
    println!("cargo:rustc-check-cfg=cfg(dev_build)");
    if !release {
        println!("cargo:rustc-cfg=dev_build");
    }

    if let Ok(build_version) = std::env::var("BUILD_VERSION") {
        println!("cargo:rustc-env=BUILD_VERSION={}", build_version);
    }

    tauri_build::build()
}
