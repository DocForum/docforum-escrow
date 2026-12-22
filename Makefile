DEV_NETWORK := escrow-local
DEV_RPC := http://quickstart:8000/rpc
DEV_FRIENDBOT := $(patsubst %/rpc,%/friendbot,$(patsubst %/soroban/rpc,%/rpc,$(DEV_RPC)))
DEV_PASSPHRASE := Standalone Network ; February 2017
WASM := contracts/escrow/target/wasm32v1-none/release/docforum_escrow.wasm

.PHONY: dev dev-all dev-build dev-deploy dev-sdk-test dev-go-test dev-python-test

dev: dev-build dev-deploy dev-sdk-test

dev-all: dev-build dev-deploy dev-sdk-test dev-go-test dev-python-test

dev-build:
	cd contracts/escrow && cargo test
	cd contracts/escrow && cargo build --target wasm32v1-none --release

dev-deploy:
	@set -eu; \
	for attempt in $$(seq 1 90); do \
	  if curl -fsS -X POST "$(DEV_RPC)" -H 'Content-Type: application/json' \
	    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' >/dev/null; then break; fi; \
	  if [ "$$attempt" -eq 90 ]; then echo "local quickstart RPC did not become healthy" >&2; exit 1; fi; \
	  sleep 2; \
	done; \
	stellar network add "$(DEV_NETWORK)" --rpc-url "$(DEV_RPC)" --network-passphrase "$(DEV_PASSPHRASE)" || true; \
	for name in deployer payer releaser stranger payee; do \
	  stellar keys generate "$$name" --network "$(DEV_NETWORK)" --overwrite >/dev/null; \
	done; \
	for name in deployer payer releaser stranger payee; do \
	  for attempt in $$(seq 1 60); do \
	    if stellar keys fund "$$name" --network "$(DEV_NETWORK)" >/dev/null 2>&1; then break; fi; \
	    if [ "$$attempt" -eq 60 ]; then echo "friendbot did not fund $$name" >&2; exit 1; fi; \
	    sleep 2; \
	  done; \
	done; \
	stellar contract alias remove native-token --network "$(DEV_NETWORK)" >/dev/null 2>&1 || true; \
	stellar contract alias remove escrow --network "$(DEV_NETWORK)" >/dev/null 2>&1 || true; \
	test -f "$(WASM)"; \
	stellar contract asset deploy --asset native --source-account deployer --network "$(DEV_NETWORK)" --alias native-token >/dev/null; \
	token_id=$$(stellar contract alias show native-token --network "$(DEV_NETWORK)"); \
	stellar contract deploy --wasm "$(WASM)" --source-account deployer --network "$(DEV_NETWORK)" --alias escrow -- --allowed_tokens '[]' --pause_admin "$$(stellar keys public-key deployer)" >/dev/null; \
	contract_id=$$(stellar contract alias show escrow --network "$(DEV_NETWORK)"); \
	{ \
	  printf 'DOCFORUM_LOCAL_RPC_URL=%s\n' "$(DEV_RPC)"; \
	  printf 'DOCFORUM_LOCAL_FRIENDBOT_URL=%s\n' "$(DEV_FRIENDBOT)"; \
	  printf 'DOCFORUM_LOCAL_NETWORK_PASSPHRASE=%s\n' "'$(DEV_PASSPHRASE)'"; \
	  printf 'DOCFORUM_LOCAL_CONTRACT_ID=%s\n' "$$contract_id"; \
	  printf 'DOCFORUM_LOCAL_PAYER_SECRET=%s\n' "$$(stellar keys secret payer)"; \
	  printf 'DOCFORUM_LOCAL_RELEASER_SECRET=%s\n' "$$(stellar keys secret releaser)"; \
	  printf 'DOCFORUM_LOCAL_STRANGER_SECRET=%s\n' "$$(stellar keys secret stranger)"; \
	  printf 'DOCFORUM_LOCAL_PAYEE=%s\n' "$$(stellar keys public-key payee)"; \
	  printf 'DOCFORUM_LOCAL_TOKEN_ID=%s\n' "$$token_id"; \
	} > .dev-env.local; \
	chmod 600 .dev-env.local; \
	echo "Local deployment written to .dev-env.local"

dev-sdk-test:
	@set -eu; \
	test -f .dev-env.local; \
	cd sdk; \
	npm ci; \
	npm run typecheck; \
	npm run build; \
	set -a; \
	. ../.dev-env.local; \
	set +a; \
	npx vitest run tests/contract-conformance.test.ts

dev-go-test:
	@set -eu; \
	test -f .dev-env.local || { echo "missing .dev-env.local; run make dev-deploy first" >&2; exit 1; }; \
	. ./.dev-env.local; \
	cd sdk-go; \
	ESCROW_INTEGRATION=1 \
	ESCROW_CONTRACT_ID="$$DOCFORUM_LOCAL_CONTRACT_ID" \
	ESCROW_TOKEN_ID="$$DOCFORUM_LOCAL_TOKEN_ID" \
	STELLAR_RPC_URL="$$DOCFORUM_LOCAL_RPC_URL" \
	STELLAR_NETWORK_PASSPHRASE="$$DOCFORUM_LOCAL_NETWORK_PASSPHRASE" \
	STELLAR_SECRET_KEY="$$DOCFORUM_LOCAL_PAYER_SECRET" \
	STELLAR_CONTRIBUTOR_SECRET_KEY="$$DOCFORUM_LOCAL_RELEASER_SECRET" \
	go test -tags=integration -count=1 -v ./...

dev-python-test:
	@set -eu; \
	test -f .dev-env.local || { echo "missing .dev-env.local; run make dev-deploy first" >&2; exit 1; }; \
	. ./.dev-env.local; \
	rpc_base="$${DOCFORUM_LOCAL_RPC_URL%/soroban/rpc}"; \
	rpc_base="$${rpc_base%/rpc}"; \
	friendbot_url="$${DOCFORUM_LOCAL_FRIENDBOT_URL:-$${rpc_base}/friendbot}"; \
	cd sdk-python; \
	if [ ! -x .venv/bin/python ]; then \
	  python3 -m venv .venv; \
	fi; \
	.venv/bin/python -m pip install --disable-pip-version-check -q -e ".[dev]"; \
	ESCROW_INTEGRATION=1 \
	ESCROW_CONTRACT_ID="$$DOCFORUM_LOCAL_CONTRACT_ID" \
	ESCROW_TOKEN_ID="$$DOCFORUM_LOCAL_TOKEN_ID" \
	STELLAR_RPC_URL="$$DOCFORUM_LOCAL_RPC_URL" \
	STELLAR_NETWORK_PASSPHRASE="$$DOCFORUM_LOCAL_NETWORK_PASSPHRASE" \
	FRIENDBOT_URL="$$friendbot_url" \
	.venv/bin/pytest -m integration -v
