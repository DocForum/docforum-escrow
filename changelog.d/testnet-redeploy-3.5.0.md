Redeployed contract 3.5.0 to testnet as
`CATAUZOJAA6C3G5CK3S3MWQB4OV4PX7GTXBREUNBWRKKKASZEIZV2B6Z` with `scripts/deploy` (source `a8e58e4`).
All six scripted live checks passed; `pause_admin` is
`GDJBRSDH4OARYUYDUDUXYTELZQMIJVZBLL4H2CDQFOHMNKNGE4ILUM7T` and `version()`
reports `3.5.0`. The SDK testnet preset, README, the escrow-action testnet workflow and SDK tests now use the new id.
This fixes the nightly testnet soak, which had failed since 2026-11-23: #389 added `Escrow.attester`, and the SDK
could no longer decode the 3.0.0 deployment's `Escrow` struct. The 3.0.0 deployment
`CB7WHNBNHEVPFTGDOWHFMDOWKLTA2Z4CBR3KZGYIVSSJNUT3OGWYSW2H` stays on testnet but is no longer the preset.
