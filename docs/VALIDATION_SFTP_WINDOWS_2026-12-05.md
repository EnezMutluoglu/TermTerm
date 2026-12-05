# Windows SFTP transfer validation — 5 December 2026

The Windows upload failure crossed the native/renderer drag boundary: Tauri enables native file drops, while the SFTP rows used HTML5 drag events. The installed Tauri API and configuration schema document that HTML5 drag/drop on Windows requires disabling native drops. Keeping both paths enabled left internal row drags unreliable.

Internal file rows now use mouse/pen pointer events and capture only after movement. Source connection and directory snapshots prevent stale drags; cancel, lost capture, window blur and hidden navigation clear them. Normal double-click folder navigation and vertical touch scrolling remain available. Native external file drops retain the existing physical-coordinate/DPI conversion.

Both panes expose a keyboard-accessible Copy action for the selection, with a visible reason when the destination is unavailable. Pasting a local file path, including Windows double-quoted paths, reads its metadata, opens the containing directory and selects the file. The new read-only `file_local_location` command is additive; existing `file_list`, transfer endpoints, overwrite rules and encrypted data formats are unchanged. Drive roots and UNC share roots remain at their roots when navigating upward.

## Passed checks

- Focused SFTP Playwright: **11/11**, including both local/remote pane orientations, pointer multiselect, downloads, remote-to-remote copies, physical-coordinate native-drop events, failed and stale directories, cancellation, missing local paths, drive/UNC root navigation, the simulated touch-scrolling contract and folder double-clicks. Independent verification repeated **11/11**.
- Native Rust resolver tests: **2/2**, independently run with Cargo 1.98.1 using `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib files::tests`. Covered quoted Unicode files, missing paths, unchanged source bytes, Windows drive root and both separator styles.
- Independent hook gate: TypeScript, **75 unit tests**, **8 hook self-tests**, staged/unstaged diff checks passed.
- Isolated development build: `tauri build --debug --no-bundle --features e2e` with `tauri.vpn-dev.conf.json`, `tauri.vpn-windows-package.conf.json` and `tauri.vpn-e2e.conf.json`. No installer or update was published.
- Real Windows/WebView2 acceptance: **2/2** against a disposable, loopback-only OpenSSH SFTP lab. Quoted Unicode/spaced Windows source paths uploaded **163,847 bytes left-to-right** and **131,103 bytes right-to-left**; actual remote files matched their SHA256 hashes. A download matched the original hash, overwrite rejection preserved the previous destination, and the destination retained no staging files.
- A real Windows mouse drag, using the Computer Use skill, uploaded **196,613 bytes from the right local pane to the left remote pane**. The actual remote SHA256 was `37d31b301577f8f552ce84a48a9da202ff43dfc891fcb767fb44cc429bc2b47f`.

The tested development executable is `.tools/vpn-windows/fix-sftp-vpn-20261205-final/termterm-vpn-dev.exe`, SHA256 `a7b6bb2ab58e2a3ba32cb11f655db332914a5319251dd25f87090c596c5e92fa`. Its staged development runtime inventory passed all 38 pinned file checks. The identity is `local.termterm.desktop.vpndev`; distribution readiness remains false.

Local-only evidence: `.lab/sftp-upload-20261205/native-result.json`, `native-before-drag.png`, `native-after-drag.png`, and the disposable native acceptance script. Generated keys, vaults and payloads remain ignored under `.lab`; the verified lab listener was stopped. The test restored the development recent-vault pointer. Installed stable TermTerm and its data were not used.

The correction has not been installed into or released as stable TermTerm. The reviewable local artifact is [TermTerm VPN Dev](../.tools/vpn-windows/fix-sftp-vpn-20261205-final/termterm-vpn-dev.exe), using the isolated development identity. No release tag, GitHub Release, stable update feed or automatic update was changed.

## Remaining coverage

Physical Explorer-to-app drag, a physical touchscreen gesture, a real UNC network share, Linux/macOS native interaction, hardware keys and production-server authentication were not tested in this SFTP change. The native external-drop callback and DPI conversion were exercised in the interface harness; the real Windows mouse test covered internal pane-to-pane dragging. This report makes no claim about the separate VPN reconnect investigation.
