NSH ?= $(or $(wildcard .tools/nsh/bin/nsh),nsh)
export CARGO_TARGET_DIR ?= $(CURDIR)/target
ifneq ($(wildcard .nsh/cargo/registry),)
export CARGO_HOME ?= $(CURDIR)/.nsh/cargo
endif
ifneq ($(wildcard .tools/typescript/lib/tsc),)
export NSH_TSC ?= $(CURDIR)/.tools/typescript/lib/tsc
endif

.PHONY: check test test-native build run mac archive smoke-mac smoke-plugin smoke-stream smoke-local smoke-stage smoke-storage smoke-icon
check:
	$(NSH) check

test:
	$(NSH) test

test-native:
	cargo test --locked --manifest-path ext/toneply-native/Cargo.toml

build:
	$(NSH) build --release

run:
	$(NSH) run --target macos

mac:
	python3 -B scripts/package-mac.py "$(NSH)"

archive: mac
	scripts/archive-mac.sh

.PHONY: linux smoke-linux
linux:
	NSH="$(NSH)" bash scripts/linux/package-linux.sh

smoke-linux:
	bash scripts/linux/smoke-linux.sh

smoke-mac:
	NSH="$(NSH)" scripts/desktop-smoke.sh

SOURCE_TARGET ?= $(shell node -p '({darwin:"macos",win32:"windows",linux:"linux"})[process.platform]')
.PHONY: source-template smoke-source smoke-source-ui
source-template:
	node --test templates/source/test.js
	node templates/source/build.js

smoke-source:
	NSH="$(NSH)" node scripts/source-smoke.mjs --target "$(SOURCE_TARGET)"

smoke-source-ui:
	NSH="$(NSH)" node scripts/source-ui-smoke.mjs --target "$(SOURCE_TARGET)"

.PHONY: plugin-template smoke-repository smoke-repository-ui smoke-repository-release
smoke-repository:
	NSH="$(NSH)" node scripts/repository-smoke.mjs

smoke-repository-release:
	NSH="$(NSH)" python3 -B scripts/release-plugin-smoke.py

smoke-repository-ui:
	NSH="$(NSH)" scripts/repository-ui-smoke.sh

plugin-template:
	NSH="$(NSH)" python3 -B scripts/test-template.py --zip dist/sources/Toneply-Music-Source.zip

smoke-plugin:
	NSH="$(NSH)" python3 -B scripts/plugin-smoke.py

smoke-stream:
	NSH="$(NSH)" node scripts/stream-smoke.mjs --run

smoke-local:
	NSH="$(NSH)" scripts/local-smoke.sh

smoke-stage:
	NSH="$(NSH)" scripts/stage-smoke.sh

smoke-storage:
	NSH="$(NSH)" scripts/storage-smoke.sh

FORMAT ?= flac
ENTRY ?= Benchmark
SCENARIO ?= background

.PHONY: test-bench bench-build bench
test-bench:
	python3 -B -m unittest discover -s tools

bench-build:
	NSH="$(NSH)" scripts/build-bench.sh "$(FORMAT)" "$(ENTRY)"

bench:
	scripts/run-bench.sh "$(SCENARIO)" "$(FORMAT)"

smoke-icon:
	NSH="$(NSH)" scripts/icon-smoke.sh
