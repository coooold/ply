.DEFAULT_GOAL := help

PNPM ?= pnpm
ARCH ?= $(shell uname -m | sed 's/x86_64/x64/')
INSTALL_DIR ?= /Applications
export INSTALL_DIR
DESKTOP_DIR := apps/ply-desktop
MAC_APP_DIR = $(if $(filter arm64,$(ARCH)),mac-arm64,mac)

.PHONY: help dev build fast-build install compile-mac check-fast-mac
.NOTPARALLEL:

help:
	@printf '%s\n' \
	  'make dev                Start Electron with DevTools and hot reload' \
	  'make build              Build a local macOS DMG for this Mac' \
	  'make build ARCH=arm64   Build for Apple Silicon (or ARCH=x64 for Intel)' \
	  'make fast-build         Build a faster local Apple Silicon DMG' \
	  'make install            Build and replace ply.app in /Applications' \
	  '                        Override the destination with INSTALL_DIR' \
	  'Prerequisite: pnpm install'

# electron-vite expects a local Electron binary and does not download it.
dev:
	@if [ -z "$${ELECTRON_EXEC_PATH:-}" ]; then $(PNPM) --dir $(DESKTOP_DIR) exec install-electron; fi
	$(PNPM) --dir $(DESKTOP_DIR) run dev -- --auto-open-devtools-for-tabs

compile-mac:
	@test "$$(uname -s)" = Darwin || { echo 'Building and installing ply requires macOS.' >&2; exit 1; }
	@case "$(ARCH)" in arm64|x64) ;; *) echo 'ARCH must be arm64 or x64.' >&2; exit 1 ;; esac
	$(PNPM) exec nx build @ply/ply-desktop

build: compile-mac
	$(PNPM) --dir $(DESKTOP_DIR) exec node --experimental-strip-types scripts/release/build.ts --platform mac --arch $(ARCH) --targets dmg --package-only
	@printf '%s\n' 'DMG output: $(DESKTOP_DIR)/release/'

check-fast-mac:
	@test "$$(uname -s)/$$(uname -m)/$(ARCH)" = Darwin/arm64/arm64 || { echo 'make fast-build requires an Apple Silicon Mac and ARCH=arm64.' >&2; exit 1; }

fast-build: check-fast-mac compile-mac
	$(PNPM) --dir $(DESKTOP_DIR) exec node --experimental-strip-types scripts/release/build.ts --platform mac --arch arm64 --targets dmg --package-only --local-fast
	@printf '%s\n' 'DMG output: $(DESKTOP_DIR)/release-fast/ply-arm64.dmg'

install: compile-mac
	$(PNPM) --dir $(DESKTOP_DIR) exec node --experimental-strip-types scripts/release/build.ts --platform mac --arch $(ARCH) --targets dir --package-only
	sh $(DESKTOP_DIR)/scripts/install-mac.sh "$(DESKTOP_DIR)/release/$(MAC_APP_DIR)/ply.app" "$$INSTALL_DIR"
