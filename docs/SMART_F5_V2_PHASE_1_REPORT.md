# Smart F5 2.0 – Phase 1: Foundation, Testing & Safe Modular Refactoring Report

**Date:** 2026-12-05  
**Branch:** `v2-development` (original `main` branch untouched)  
**Platform Tested:** Windows (`win32`, Node.js `v26.13.0`)

---

## 1. New Project Structure

```text
Smart-F5/
├── extension.js                        # Thin VS Code entry point (activate / deactivate)
├── src/
│   ├── core/
│   │   ├── executionManager.js         # Build & run orchestration, cancellation, Output Channel logging
│   │   └── processManager.js           # Safe child_process lifecycle, tree kill, session isolation
│   ├── detection/
│   │   └── toolDetector.js             # Language detection, Java parser, async cached toolchain discovery
│   └── utils/
│       └── platform.js                 # OS detection, PATH handling, executable extensions, isolated OS paths
├── test/
│   └── unit/
│       ├── vscodeMock.js               # Lightweight VS Code API mock for node:test
│       ├── baseline.test.js            # Baseline v1.0 behavior tests
│       ├── platform.test.js            # Platform utility unit tests
│       ├── toolDetector.test.js        # Language, Java parser, and async tool discovery tests
│       ├── processManager.test.js      # Process spawning, tree kill, and race-condition tests
│       └── executionManager.test.js    # ExecutionManager unit & real Windows C/C++/Java/Python E2E tests
├── docs/
│   ├── SMART_F5_V2_PHASE_0_AUDIT.md
│   └── SMART_F5_V2_PHASE_1_REPORT.md
├── package.json                        # Added "test" script; contributions unchanged
├── package-lock.json
├── README.md
└── LICENSE
```

---

## 2. New Modules and Responsibilities

- **`src/utils/platform.js`**
  - Isolates OS checks (`isWindows`, `isMacOS`, `isLinux`), executable extension helpers (`.exe` vs `""`), `path.delimiter` handling, case-insensitive `PATH` prepending, pure-Node `findInPath()` scanning (replacing `where.exe`), executable permission checks, and OS-specific toolchain search directories (`getToolchainSearchPaths()`).
- **`src/core/processManager.js`**
  - Manages both buffered (`runBuffered`, used for compilation) and streaming (`runStreaming`, used for execution) processes with `shell: false`.
  - Uses `StringDecoder("utf8")` to prevent split multi-byte UTF-8 characters.
  - Implements `terminateProcessTree()` using `taskkill /PID <pid> /T /F` via `execFile` on Windows (and process-group `SIGTERM` on POSIX).
  - Assigns monotonic `sessionId` tokens (`beginSession()`, `isCurrentSession()`) so stopped or superseded processes cannot leak stale output or `close` events into a new run.
  - Formats `ENOENT`, `EACCES`/`EPERM`, and spawn errors into actionable messages.
- **`src/detection/toolDetector.js`**
  - Preserves `detectLanguage()` and `parseJavaFile()` from v1.0.
  - Replaces synchronous `execSync`/`spawnSync` calls with asynchronous `cp.execFile` checks (`isWorkingExecutableAsync()`) and TTL-cached discovery (`ToolDetector`) with `forceRefresh` support for `smart-f5.detectTools`.
  - Fixes `findWorkingPython()` so it returns `null` when no verified interpreter is found.
- **`src/core/executionManager.js`**
  - Coordinates `runActiveFile()`, `stop()`, and `detectTools()`.
  - Deduplicates C and C++ build-and-run logic into `_compileAndRunNative()`.
  - Enforces a concurrency guard (`_isStarting`), checks `uri.scheme === "file"`, and aborts cleanly if `saveBeforeRun` save is cancelled.

---

## 3. Files Changed

- **Modified:** `extension.js` (refactored into thin entry point delegating to `ExecutionManager`, `ProcessManager`, `ToolDetector`)
- **Modified:** `package.json` (added `"test": "node --test test/unit/*.test.js"` script; commands, keybindings, menus, and configuration left unchanged)
- **Created:** `src/utils/platform.js`, `src/core/processManager.js`, `src/detection/toolDetector.js`, `src/core/executionManager.js`
- **Created:** `test/unit/vscodeMock.js`, `test/unit/baseline.test.js`, `test/unit/platform.test.js`, `test/unit/toolDetector.test.js`, `test/unit/processManager.test.js`, `test/unit/executionManager.test.js`
- **Created:** `docs/SMART_F5_V2_PHASE_1_REPORT.md`

---

## 4. Bugs Fixed

1. **Python detection false-positive fallback:** `findWorkingPython()` no longer falls back to the unverified `"python"` string; it returns `null` when no working interpreter is found, allowing `showMissingToolError()` and `smart-f5.detectTools` to report missing Python accurately. Also fixed MSYS2 `python.exe` direct binary lookup.
2. **Windows process-tree termination & compiler cancellation:** `stopActiveProcess()` now terminates the full Windows process tree via `taskkill /PID <pid> /T /F` and tracks compilation processes (`runBuffered`) in addition to runtime processes (`runStreaming`).
3. **Stale process output race condition:** `beginSession()` + `stopped` flags prevent stopped or older processes from appending late output or `[Smart F5] Process exited...` into a newly cleared Output Channel.
4. **Synchronous Extension Host blocking:** Replaced `execSync("where.exe ...")` and `spawnSync(..., { timeout: 3000 })` with pure-Node `PATH` scanning and async `execFile` validation.
5. **Shell interpolation in tool lookup:** Removed `execSync(\`where.exe ${tool}\`)` completely.
6. **Execution guardrails:** Added concurrency lock (`_isStarting`), `uri.scheme === "file"` validation, and save-cancellation handling when `smartF5.saveBeforeRun` is enabled.
7. **Duplicate C/C++ build/run logic:** Consolidated into `ExecutionManager._compileAndRunNative()`.
8. **JDK validation & sorting:** `findWorkingJavaJdk()` now validates `javac` and `java` asynchronously and sorts discovered JDKs (preserving JDK 21 preference while sorting others numerically descending).

---

## 5. Tests Created

Using Node.js built-in `node:test` and `node:assert/strict` (zero new dependencies):
- `test/unit/baseline.test.js` (7 tests): Extension activation, command registration, no-editor / untitled / unsupported file handling, `saveBeforeRun`, `stop` when idle, `detectTools` output.
- `test/unit/platform.test.js` (6 tests): OS detection, `.exe` vs POSIX extensions, `PATH` delimiter & `prependToPath`, quoted `PATH` entries, `findInPath`, OS-isolated search paths.
- `test/unit/toolDetector.test.js` (5 tests): `detectLanguage`, `parseJavaFile` (default & nested packages), Python unavailable (`null`) vs verified + cached, C/C++ `C:\MinGW\` skip.
- `test/unit/processManager.test.js` (5 tests): Error formatting, `runBuffered` capture & `ENOENT`, `stopActiveProcess()` tree termination, stale session isolation.
- `test/unit/executionManager.test.js` (6 tests): Save cancellation, non-file URI rejection, missing Python & C++ errors, C++ build failure handling, and real end-to-end execution on Windows for C, C++, Java, and Python.

---

## 6. Tests Executed and Results

- **Pre-refactor Baseline (`node --test test/unit/baseline.test.js`):** 7/7 passed.
- **Full Phase 1 Suite (`npm.cmd test` / `node --test test/unit/*.test.js`):** 29/29 passed (`0` failed, `0` skipped).
- **Verified Local Windows Toolchains Executed End-to-End:**
  - C (`C:\msys64\ucrt64\bin\gcc.exe`)
  - C++ (`C:\msys64\ucrt64\bin\g++.exe`)
  - Java (`C:\Program Files\Eclipse Adoptium\jdk-21.0.12.8-hotspot\bin\javac.exe` & `java.exe`)
  - Python (`C:\Users\LENOVO\AppData\Local\Programs\Python\Python312\python.exe`)

---

## 7. Existing Features Preserved

- Commands: `smart-f5.run`, `smart-f5.stop`, `smart-f5.detectTools`
- Keybindings: `F5`, `Ctrl+F5`, `Shift+F5`
- Editor title Run button and context menu entry
- `smartF5.saveBeforeRun` configuration
- Single-file C, C++, Java, and Python compilation/execution and Output Channel streaming

---

## 8. Remaining Limitations & Known Issues

1. **Interactive Terminal (`stdin`) Support:** Execution still streams to the VS Code Output Channel (`stdio: 'pipe'`), so programs reading `stdin` (`scanf`, `cin`, `Scanner`, `input()`) will block waiting for input. Designing a non-disruptive Integrated Terminal runner (`terminalRunner.js`) is deferred to Phase 2.
2. **Linux & macOS Validation:** Cross-platform path and process helpers are structured for Linux/macOS, but only Windows has been executed and verified. Linux and macOS remain unvalidated until Phase 3.
3. **VS Code Extension Host Integration Tests:** Unit tests run with a lightweight `vscode` mock (`vscodeMock.js`); full `@vscode/test-electron` Extension Host tests (including keybinding `when` clauses) are not yet set up.
4. **Unchanged `package.json` Metadata:** `package.json` `repository.url` (`Amrit/smart-f5`) and `Shift+F5` `"when": "editorTextFocus"` were left untouched in Phase 1 to preserve exact v1.0 manifest compatibility.

---

## 9. Recommended Phase 2 Tasks

1. **Interactive Terminal Runner:** Add `src/terminal/terminalRunner.js` and `smartF5.runInTerminal` setting so interactive programs (`stdin`) run smoothly in VS Code's Integrated Terminal while preserving Output Channel mode as an option.
2. **Configuration Manager & Custom Settings:** Add `src/configuration/configManager.js` for custom compiler/interpreter paths, compiler flags, and build output directory / cleanup options.
3. **UI Enhancements:** Add a Status Bar run/stop indicator (`src/ui/statusBar.js`) and refine `package.json` `Shift+F5` `when` clause + `repository.url`.
4. **VS Code Integration Tests:** Add `@vscode/test-electron` integration tests in `test/integration/`.
