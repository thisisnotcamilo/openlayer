use std::path::Path;

/// Compiles in the contract hash the API serves in its discovery document, read from the same
/// committed file, so discovery can refuse a server built from another contract (ADR 0014).
fn main() {
    let generated = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../contracts/openlayer-api-contract/src/contract-hash.generated.ts");
    println!("cargo:rerun-if-changed={}", generated.display());
    let text = std::fs::read_to_string(&generated)
        .unwrap_or_else(|error| panic!("could not read {}: {error}", generated.display()));
    let hash = text
        .split("CONTRACT_HASH = '")
        .nth(1)
        .and_then(|rest| rest.split('\'').next())
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .unwrap_or_else(|| {
            panic!(
                "{} does not declare CONTRACT_HASH as 64 hex digits",
                generated.display()
            )
        });
    println!("cargo:rustc-env=OPENLAYER_CONTRACT_HASH={hash}");
}
