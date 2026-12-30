.DEFAULT_GOAL := help
.PHONY: help arch lint fmt-check validate test build check

OXLINT := ../linear-bits/node_modules/.bin/oxlint
OXFMT := ../linear-bits/node_modules/.bin/oxfmt

help: ## Show available targets
	@echo "make arch | lint | fmt-check | validate | test | build | check"

arch: ## Run architecture and dependency checks
	npm run arch

lint: ## Run oxlint via sibling linear-bits toolchain when present
	@if [ -x "$(OXLINT)" ]; then $(OXLINT) --no-error-on-unmatched-pattern src bin scripts test; else echo "oxlint not found at $(OXLINT); skipping"; fi

fmt-check: ## Check formatting with oxfmt via sibling linear-bits toolchain when present
	@if [ -x "$(OXFMT)" ]; then $(OXFMT) --check src bin scripts test; else echo "oxfmt not found at $(OXFMT); skipping"; fi

validate: ## Validate MCP manifests
	npm run validate

test: ## Run Node native tests
	npm test

build: ## Build .mcpb bundle
	npm run build:mcpb

check: ## Run arch, validate, test, and build in parallel where independent
	@set -e; logdir=$$(mktemp -d); trap 'rm -rf -- "$$logdir"' EXIT; \
	npm run arch >"$$logdir/arch.log" 2>&1 & p_arch=$$!; \
	npm run validate >"$$logdir/validate.log" 2>&1 & p_val=$$!; \
	npm test >"$$logdir/test.log" 2>&1 & p_test=$$!; \
	npm run build:mcpb >"$$logdir/build.log" 2>&1 & p_build=$$!; \
	rc=0; for pair in "arch:$$p_arch" "validate:$$p_val" "test:$$p_test" "build:$$p_build"; do \
		name="$${pair%%:*}"; pid="$${pair#*:}"; \
		if ! wait "$$pid"; then rc=1; echo "--- FAILED: $$name ---" >&2; fi; \
		cat "$$logdir/$$name.log"; \
	done; exit $$rc
