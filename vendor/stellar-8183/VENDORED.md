# Vendored: trionlabs/stellar-8183

Source: https://github.com/trionlabs/stellar-8183
Upstream commit: 97363501078154c65179208985e56ebb3b326ec7 (committed 2026-08-17)
License: MIT, see LICENSE in this folder (copied unmodified).

What is here: the four contract crates `interfaces`, `commerce`, `sla-hook` and `test-hooks`, each with its
`Cargo.toml` and `src/`, byte for byte as upstream. Not copied: the TypeScript packages, scripts, docs,
deployment records and `test_snapshots/`.
Also not copied: upstream's `rust-toolchain.toml`, which pins Rust 1.96.0. The crates take their version
and dependency settings (`soroban-sdk`) from the workspace root of this repository, so no file in this
folder was edited to move from soroban-sdk 27.0.3 to 30.0.0.

This commit adds only this folder. Everything else in the repository was written after it.
