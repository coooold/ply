.DEFAULT_GOAL := help

PNPM ?= pnpm
ARCH ?= $(shell uname -m | sed 's/x86_64/x64/')
INSTALL_DIR ?= /Applications
export INSTALL_DIR
DESKTOP_DIR := apps/ply-desktop
MAC_APP_DIR = $(if $(filter arm64,$(ARCH)),mac-arm64,mac)

.PHONY: help dev build install compile-mac
.NOTPARALLEL:

help:
	@printf '%s\n' \
	  'make dev                Start Electron with DevTools and hot reload' \
	  'make build              Build a local macOS DMG for this Mac' \
	  'make build ARCH=arm64   Build for Apple Silicon (or ARCH=x64 for Intel)' \
	  'make install            Build and replace ply.app in /Applications' \
	  '                        Override the destination with INSTALL_DIR' \
	  'Prerequisite: pnpm install'

dev:
	$(PNPM) --dir $(DESKTOP_DIR) run dev -- --auto-open-devtools-for-tabs

compile-mac:
	@test "$$(uname -s)" = Darwin || { echo 'Building and installing ply requires macOS.' >&2; exit 1; }
	@case "$(ARCH)" in arm64|x64) ;; *) echo 'ARCH must be arm64 or x64.' >&2; exit 1 ;; esac
	$(PNPM) exec nx build @ply/ply-desktop

build: compile-mac
	$(PNPM) --dir $(DESKTOP_DIR) exec node --experimental-strip-types scripts/release/build.ts --platform mac --arch $(ARCH) --targets dmg --package-only
	@printf '%s\n' 'DMG output: $(DESKTOP_DIR)/release/'

install: compile-mac
	$(PNPM) --dir $(DESKTOP_DIR) exec node --experimental-strip-types scripts/release/build.ts --platform mac --arch $(ARCH) --targets dir --package-only
	sh $(DESKTOP_DIR)/scripts/install-mac.sh "$(DESKTOP_DIR)/release/$(MAC_APP_DIR)/ply.app" "$$INSTALL_DIR"
