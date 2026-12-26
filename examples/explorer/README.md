# Static escrow explorer

A read-only, testnet-only browser page for inspecting a DocForum escrow by
contract ID and escrow ID. It reads escrow terms, token metadata, settlement
status, and retained lifecycle events through the TypeScript SDK.

The page never requests a wallet, secret key, signature, or transaction
submission. Mainnet is intentionally disabled until the project's independent
security review is complete.

## Run locally

From this directory:

```bash
npm ci
npm run dev
```

The explorer imports the SDK source from this repository; the build workflow
installs the SDK's dependencies before building this app. The explorer also
loads the Node.js type definitions required by SDK source files that use
Node-compatible Buffer APIs.
