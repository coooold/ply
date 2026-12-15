.PHONY: app
app:
	@if [ "$$(uname -s)" != Darwin ] || [ "$$(uname -m)" != arm64 ]; then \
		printf '%s\n' '请在 Apple Silicon Mac 的原生 arm64 终端运行 make app。' >&2; \
		exit 1; \
	fi
	npm ci
	npm run package -- --bundles app
	mkdir -p release
	rm -rf release/Ply.app
	ditto src-tauri/target/release/bundle/macos/Ply.app release/Ply.app
	@printf '%s\n' '应用输出路径：release/Ply.app'

.PHONY: clean
clean:
	rm -rf -- dist .cache/tauri-frontend native/target src-tauri/target src-tauri/gen
