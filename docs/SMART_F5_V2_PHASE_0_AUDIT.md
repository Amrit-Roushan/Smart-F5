# Smart F5 2.0 – Phase 0: Complete Project Audit & Development Preparation

**Date:** 2026-12-05  
**Branch:** `v2-development` (tracking `origin/v2-development`)  
**Base Commit:** `578fbef` (`Initial release of Smart F5 v1.0.0`)  
**Scope:** Read-only audit of Smart F5 v1.0.0 prior to v2.0 refactoring. No source files, dependencies, or Git history were modified.

---

## 1. Git & Project Safety Verification

| Check | Verified Result |
| --- | --- |
| Current branch | `v2-development` (tracking `origin/v2-development`) |
| `main` branch status | Untouched (`remotes/origin/HEAD -> origin/main`) |
| Working tree status | Clean (no modified or untracked files) |
| Latest commit | `578fbef Initial release of Smart F5 v1.0.0` |

### Current Project Structure

```text
Smart F5/
├── .git/                    # Git metadata (on v2-development)
├── node_modules/            # Installed devDependencies (vsce, @types/node, @types/vscode)
├── .gitignore               # Ignores node_modules/, *.vsix, *.exe, *.o, *.obj, *.class, logs, .vscode/
├── .vscodeignore            # Excludes .vscode/**, .vscode-test/**, node_modules/**, .git/**, binaries, package-lock.json
├── extension.js             # Entire extension implementation (590 lines, CommonJS)
├── LICENSE                  # MIT License (Copyright (c) 2026 Amrit)
├── package.json             # Extension manifest, commands, keybindings, menus, configuration
├── package-lock.json        # Lockfile (lockfileVersion 3)
├── README.md                # User documentation for v1.0.0
└── smart-f5-1.0.0.vsix      # Local packaged VSIX artifact (gitignored)
```

---

## 2. Existing Feature Inventory

| Feature | Status | Verified Implementation |
| --- | --- | --- |
| C execution | **Supported** (single-file, Windows) | `handleC()` compiles via `gcc`/`clang` (`-g <file> -o <base>.exe`) and runs `<base>.exe` |
| C++ execution | **Supported** (single-file, Windows) | `handleCpp()` compiles via `g++`/`clang++` (`-g <file> -o <base>.exe`) and runs `<base>.exe` |
| Java execution | **Supported** (single-file, Windows) | `handleJava()` compiles via `javac -g <file>`, parses package/class in `parseJavaFile()`, runs `java -cp <root> <fqcn>` |
| Python execution | **Supported** (with detection bug) | `handlePython()` runs `python -u <file>` via `findWorkingPython()` |
| `F5` – Run | **Supported** | Bound to `smart-f5.run` when `editorTextFocus` and extension matches `.(c|cpp|cc|cxx|h|hpp|java|py)$` |
| `Ctrl+F5` – Run without debugging | **Aliased to Run** | Bound to the exact same `smart-f5.run` command; no separate debug vs non-debug behavior exists |
| `Shift+F5` – Stop execution | **Supported** (with limitations) | Bound to `smart-f5.stop` when `editorTextFocus`; calls `stopActiveProcess()` |
| Automatic file saving | **Supported** | Checks `smartF5.saveBeforeRun` (default `true`) and `editor.document.isDirty`, then `await editor.document.save()` |
| Compiler & interpreter detection | **Supported** (Windows-only) | `findWorkingCppCompiler()`, `findWorkingCCompiler()`, `findWorkingJavaJdk()`, `findWorkingPython()`, `smart-f5.detectTools` |
| VS Code Output Channel | **Supported** | Creates `"Smart F5"` `OutputChannel`, clears on run, streams `stdout`/`stderr` |
| Editor Run button | **Supported** | `menus.editor/title` (`group: "navigation"`) and `menus.editor/context` (`group: "navigation@1"`) |

---

## 3. Verified Implementation Details

### 3.1 Extension Lifecycle (`extension.js:15-39, 583-585`)
- **Main entry:** `./extension.js` (`package.json:34`).
- **Activation events (`package.json:27-33`):** `onStartupFinished`, `onLanguage:cpp`, `onLanguage:c`, `onLanguage:java`, `onLanguage:python`.
- **`activate(context)`:** Creates `vscode.window.createOutputChannel("Smart F5")` and registers three commands (`smart-f5.run`, `smart-f5.stop`, `smart-f5.detectTools`), pushing all disposables into `context.subscriptions`.
- **`deactivate()`:** Calls `stopActiveProcess()`.

### 3.2 Commands, Keybindings, and Menus (`package.json:36-94`)
- **Commands:**
  - `smart-f5.run` (`Smart F5: Build & Run`, icon `$(play)`)
  - `smart-f5.stop` (`Smart F5: Stop Active Process`, icon `$(debug-stop)`)
  - `smart-f5.detectTools` (`Smart F5: Detect Installed Compilers & Tools`)
- **Keybindings:**
  - `f5` and `ctrl+f5` -> `smart-f5.run` (`when: editorTextFocus && resourceExtname =~ /\.(c|cpp|cc|cxx|h|hpp|java|py)$/i`)
  - `shift+f5` -> `smart-f5.stop` (`when: editorTextFocus`)
- **Menus:**
  - `editor/title` (`navigation`) and `editor/context` (`navigation@1`) -> `smart-f5.run` when `editorLangId` is `cpp`/`c`/`java`/`python` or `resourceExtname` matches `.(c|cpp|cc|cxx|h|hpp|java|py)$`.
- **Configuration:**
  - `smartF5.saveBeforeRun` (`boolean`, default `true`).

### 3.3 Language Detection (`extension.js:94-114`)
- `detectLanguage(languageId, ext)` checks `languageId` first (`["cpp", "c", "java", "python"]`), then falls back to file extension:
  - `.cpp`, `.cc`, `.cxx`, `.hpp`, `.h` -> `"cpp"`
  - `.c` -> `"c"`
  - `.java` -> `"java"`
  - `.py` -> `"python"`
  - Anything else -> `null`

### 3.4 Process Execution & Termination (`extension.js:273-338`)
- **`spawnProcess(command, args, cwd, extraPath)`:** Used for compilation (`gcc`, `g++`, `javac`). Spawns with `shell: false`, buffers `stdout` and `stderr` in strings, resolves `{ code, stdout, stderr }`. Does **not** track `activeChildProcess`.
- **`streamProcess(command, args, cwd, extraPath)`:** Used for running the compiled binary, `java`, or `python`. Spawns with `shell: false`, sets `activeChildProcess = proc`, streams `stdout`/`stderr` to `outputChannel`, clears `activeChildProcess` on `error` or `close`.
- **`stopActiveProcess()`:** If `activeChildProcess` is set, calls `kill("SIGTERM")` followed immediately by `kill("SIGKILL")`, sets `activeChildProcess = null`, and logs `[Smart F5] Process stopped.`.

### 3.5 Dependencies (`package.json:99-103`)
- **Runtime dependencies:** None (`dependencies` field is absent; uses Node built-ins `child_process`, `path`, `fs`, `os` and `vscode`).
- **Dev dependencies:** `@types/node: ^20.0.0`, `@types/vscode: ^1.80.0`, `@vscode/vsce: ^3.2.1`.

---

## 4. Bugs & Technical Debt

### Critical

1. **`findWorkingPython()` never returns `null` when Python is missing (`extension.js:496`)**
   - `return unique[0] || whereList[0] || "python";` falls back to the literal string `"python"`.
   - Consequently, `if (!python)` in `handlePython()` (`line 251`) is unreachable, `showMissingToolError()` is never triggered for Python, and `handleDetectTools()` (`line 572`) prints `Python Interpreter : python` even when Python is not installed. Execution then fails later with `ENOENT`.
   - Related dead/broken discovery code in `findWorkingPython()`:
     - `line 472`: `if (base.endsWith(".exe") ...)` never matches because `candidateDirs` contains only directory paths.
     - `lines 464-465`: MSYS2 `bin` directories are scanned for subdirectories named `python*`, whereas MSYS2 places `python.exe` directly in `bin\python.exe`.

2. **`stopActiveProcess()` cannot reliably kill process trees and races with `close` (`extension.js:329-338`)**
   - Calling `kill("SIGTERM")` and `kill("SIGKILL")` on Windows only terminates the direct child PID (via `TerminateProcess`), leaving child processes spawned by `python`, `java`, or wrapper binaries orphaned.
   - `activeChildProcess = null` is set immediately before the `close` event fires; if `executeSmartF5()` restarts immediately, the old process's `close` handler can append `[Smart F5] Process exited...` into the newly cleared Output Channel.
   - `spawnProcess()` (compilation step) does not set `activeChildProcess`, so a hung compiler invocation cannot be stopped with `Shift+F5`.

### High

3. **Interactive programs hang indefinitely (`extension.js:280`)**
   - `cp.spawn(..., { shell: false })` uses default `stdio` (`'pipe'` for `stdin`). Because nothing writes to `proc.stdin` or closes it, programs reading standard input (`scanf`, `cin`, `Scanner`, `input()`) block forever with no way for the user to type input.

4. **Synchronous tool discovery blocks the Extension Host (`extension.js:344-497`)**
   - `cp.execSync("where.exe ...")`, `cp.spawnSync(exePath, ["--version"], { timeout: 3000 })`, and synchronous `fs.existsSync`/`fs.readdirSync` run on the VS Code Extension Host main thread. On cold caches or slow AV scans, each candidate can stall the extension host for up to 3 seconds.

5. **Incorrect repository URL and restrictive `Shift+F5` context (`package.json:6-11, 64-67`)**
   - `package.json` lists `"url": "https://github.com/Amrit/smart-f5"` instead of `https://github.com/Amrit-Roushan/Smart-F5`.
   - `smart-f5.stop` keybinding requires `"when": "editorTextFocus"`, so pressing `Shift+F5` while focus is inside the Output Channel does not stop the running process.

### Medium

6. **JDK validation and version selection flaws (`extension.js:404-449`)**
   - `findWorkingJavaJdk()` only checks `fs.existsSync`, not whether `javac`/`java` actually execute.
   - Hardcodes preference for `"21"` (`line 438`) and otherwise returns `allJdks[0]` in filesystem/alphabetical order (which can pick JDK 11 over JDK 22).
   - `javac` is invoked without `-encoding UTF-8`, which can fail on Windows when source files contain UTF-8 characters under a non-UTF-8 system locale.
   - `.class` artifacts are emitted directly into the source directory.

7. **Duplicate build/run logic in `handleCpp` and `handleC` (`extension.js:119-202`)**
   - Both functions duplicate compiler lookup messaging, `spawnProcess` invocation, error formatting, `compilerDir` PATH injection, and `streamProcess` invocation.

8. **Header files (`.h`, `.hpp`) are treated as executable C++ programs (`package.json:56,61,74,81`, `extension.js:102-104`)**
   - Pressing `F5` on a `.h` or `.hpp` file passes it directly to `g++ -g file.h -o file.exe`, which cannot produce a runnable program and misclassifies C `.h` headers as C++.

9. **No execution concurrency guard (`extension.js:44-89`)**
   - Rapidly pressing `F5` twice while `editor.document.save()` or compilation is in flight can run two `executeSmartF5()` flows concurrently, interleaving Output Channel logs.

10. **Missing URI scheme & save-failure checks (`extension.js:49-57`)**
    - Checks `editor.document.isUntitled`, but does not check `editor.document.uri.scheme === "file"` (virtual documents like `git:` or `vscode-vfs:` do not map to local disk paths).
    - Does not check the boolean return value of `await editor.document.save()`; if saving fails or is cancelled, stale code on disk is compiled/run.

### Low

11. **`deactivate()` logs to `outputChannel` during shutdown (`extension.js:583-585, 336`)**
    - `outputChannel` may already be disposed when `deactivate()` runs.
12. **Chunked UTF-8 decoding & unbounded compiler output buffering (`extension.js:283-289, 316-317`)**
    - `d.toString()` on raw `Buffer` chunks can split multi-byte UTF-8 characters across chunk boundaries; `spawnProcess` buffers unbounded compiler output in memory.
13. **No automated tests, linter, or `test` script in `package.json`**
    - No regression safety net exists before refactoring.

---

## 5. Security Observations

1. **[High] Shell interpolation in `getWherePaths(tool)` (`extension.js:346`)**
   - `cp.execSync(\`where.exe ${tool}\`, ...)` invokes a shell with string interpolation. While all current callers pass hardcoded literals (`"g++"`, `"gcc"`, `"javac"`, `"java"`, `"python"`), this pattern is vulnerable to command injection if `tool` is ever sourced from user settings or workspace config.
   - **Fix:** Replace with `execFileSync("where.exe", [tool])` or pure-Node `process.env.PATH` scanning (recommended for cross-platform support).
2. **[Low] `streamProcess` / `spawnProcess` (`extension.js:280, 312`)**
   - Already uses `cp.spawn(command, args, { shell: false })`, which safely avoids shell injection during build and execution. This must be preserved in v2.0.
3. **[Low] Untrusted workspace / executable path resolution**
   - Currently `cwd` is the file's directory (`dir`), and compilers are resolved from fixed system paths + `PATH`. In future multi-file/project config features (`.smartf5.json`), VS Code's Workspace Trust API (`vscode.workspace.isTrusted`) should be respected before executing project-defined commands.

---

## 6. Windows-Specific Limitations (Cross-Platform Gap Analysis)

| Area | Current Windows-Only Implementation | Required for Linux / macOS |
| --- | --- | --- |
| Executable extension | Hardcodes `.exe` (`${base}.exe`, `javac.exe`, `java.exe`, `python.exe`) | Use `process.platform === "win32" ? ".exe" : ""` |
| Tool lookup command | Calls `where.exe ${tool}` (`extension.js:346`) | Scan `process.env.PATH.split(path.delimiter)` in Node.js (or `which` on POSIX) |
| `PATH` delimiter | Hardcodes `";"` (`lines 277, 310`) | Use `path.delimiter` (`;` on Windows, `:` on POSIX); handle Windows case-insensitive `Path`/`PATH` |
| Search directories | Hardcodes `C:\msys64`, `C:\MinGW`, `C:\Program Files`, `AppData\Local\Programs\Python` | Add OS-specific search paths (`/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin`, `/Library/Java/JavaVirtualMachines`, `/usr/lib/jvm`, `~/.pyenv`) |
| Python binary name | Searches only `python` (`line 488`) | Search `python3` first on Linux/macOS, then `python` |
| File permissions | Uses `fs.existsSync` only | Check `fs.accessSync(p, fs.constants.X_OK)` on POSIX |
| Process termination | `kill("SIGTERM")` + `kill("SIGKILL")` | Windows: `taskkill /PID <pid> /T /F`; POSIX: spawn with `detached: true` and `process.kill(-pid, "SIGTERM")` |

---

## 7. Proposed Modular Architecture (Smart F5 2.0)

### JavaScript vs. TypeScript Evaluation
- **Recommendation: Retain JavaScript (CommonJS) with JSDoc types + `tsconfig.json` (`checkJs: true`, `noEmit: true`) for Phase 1–3.**
- **Rationale:**
  - Keeps zero build-step packaging (`vsce package --no-dependencies`), preserving v1.0 simplicity.
  - `@types/node` and `@types/vscode` are already installed in `devDependencies`.
  - Allows gradual, file-by-file extraction from `extension.js` with full IDE type checking (`tsc --noEmit`) without a risky rewrite.
  - TypeScript compilation (`tsc`/`esbuild`) can be adopted later if module count or contributor needs justify it.

### Proposed Directory Layout

```text
Smart-F5/
├── extension.js                  # Thin root shim re-exporting src/extension.js (or update package.json main)
├── src/
│   ├── extension.js              # Activation, command registration, disposal
│   ├── core/
│   │   ├── executionManager.js   # Concurrency lock, save-before-run, adapter dispatch
│   │   ├── processManager.js     # Spawn, stream, timeout, cross-platform tree termination
│   │   └── adapterRegistry.js    # Maps languageId / extension -> language adapter
│   ├── detection/
│   │   ├── languageDetector.js   # Pure language resolution
│   │   ├── runtimeDetector.js    # Async cached toolchain discovery
│   │   └── projectDetector.js    # Single-file vs multi-file / project root detection
│   ├── adapters/
│   │   ├── baseAdapter.js        # Shared compile-and-run helper for compiled languages
│   │   ├── c/cAdapter.js         # C build & run
│   │   ├── cpp/cppAdapter.js     # C++ build & run
│   │   ├── java/javaAdapter.js   # Java parser, compile, classpath execution
│   │   └── python/pythonAdapter.js
│   ├── terminal/
│   │   ├── outputRunner.js       # OutputChannel streaming runner
│   │   └── terminalRunner.js     # VS Code Integrated Terminal runner (for interactive stdin)
│   ├── configuration/
│   │   └── configManager.js      # Validated smartF5.* settings reader
│   ├── ui/
│   │   ├── statusBar.js          # Running / Idle status bar indicator
│   │   └── notifications.js      # Consistent user alerts & tool-missing prompts
│   └── utils/
│       └── platform.js           # OS helpers, path.delimiter, exe extension, PATH scanner
├── test/
│   ├── unit/                     # Node test runner (node:test) with vscode mock
│   └── integration/              # VS Code Extension Host tests (@vscode/test-electron)
├── docs/
│   └── SMART_F5_V2_PHASE_0_AUDIT.md
├── package.json
├── package-lock.json
├── README.md
└── LICENSE
```

---

## 8. Recommended Development Roadmap

1. **Phase 1 – Foundation, Bug Fixes & Modularization (Windows-first)**
   - Fix Critical/High bugs (`findWorkingPython` fallback, Windows process-tree kill, async tool detection, concurrency lock, `file:` URI & save-result checks, `package.json` repo URL & `Shift+F5` `when` clause).
   - Extract `extension.js` into modular `src/` files while preserving 100% of v1.0 behavior.
   - Establish baseline unit tests (`node:test`).
2. **Phase 2 – Core UX & Interactive Execution**
   - Add Integrated Terminal execution mode (solves interactive `stdin` hanging) with configurable `smartF5.runInTerminal` setting.
   - Add status bar indicator (`Running...` / `Stop`), configurable compiler/interpreter paths and custom flags, and optional build artifact directory / cleanup.
3. **Phase 3 – Cross-Platform Compatibility (Linux & macOS)**
   - Replace `where.exe` with pure-Node `PATH` scanning, add Linux/macOS toolchain paths, `python3` support, `path.delimiter`, and POSIX process-group termination.
4. **Phase 4 – Language Expansion**
   - Tier 1: JavaScript (Node.js), TypeScript (`tsx`/`ts-node`), Go, Rust.
   - Tier 2: C# (`dotnet`), Kotlin, PHP, Ruby.
5. **Phase 5 – Project & Debugger Support**
   - Multi-file C/C++ & CMake, Java multi-file/Maven/Gradle, Node.js `package.json` scripts, `.smartf5.json` run profiles, and VS Code Debugger (`F5` debug vs `Ctrl+F5` run without debugging).

---

## 9. Testing Strategy

### Baseline Behaviors to Lock Down Before Refactoring
- `detectLanguage(languageId, ext)` mapping for all supported/unsupported extensions and `languageId` overrides.
- `parseJavaFile(filePath)` package extraction, `public class` detection, and `classpathRoot` traversal.
- `executeSmartF5` guardrails: no active editor, untitled file, unsupported file, `saveBeforeRun` toggle.
- `handleDetectTools` output format when tools are present vs missing.

### Test Layers
- **Unit Tests (`test/unit/`):** Use Node's built-in `node:test` + `node:assert` (zero new dependencies) with a lightweight mock of the `vscode` module. Cover:
  - Language detection & Java source parsing.
  - Platform helpers & `PATH` scanning (mocked `fs` and `child_process`).
  - `processManager` argument passing (`shell: false`), exit code handling, and tree termination.
  - `configManager` defaults and invalid setting fallbacks.
- **Integration Tests (`test/integration/`):** Use `@vscode/test-electron` to launch a real VS Code Extension Host and verify:
  - Extension activation & command registration (`smart-f5.run`, `smart-f5.stop`, `smart-f5.detectTools`).
  - End-to-end execution of sample C, C++, Java, and Python fixtures (and graceful error messages when a tool is absent).
  - Process termination via `smart-f5.stop` on a long-running script.
  - Cross-platform CI matrix (`windows-latest`, `ubuntu-latest`, `macos-latest`) once Phase 3 lands.

---

## 10. Step-by-Step Phase 1 Implementation Plan

1. **Baseline Tests First:** Add `test/unit/` using `node:test` and `npm test` script in `package.json` (no new dependencies) to lock down `detectLanguage` and `parseJavaFile` behavior.
2. **Create `src/utils/platform.js` & `src/configuration/configManager.js`:** Centralize OS checks, `path.delimiter`, executable extensions, and validated settings.
3. **Create `src/core/processManager.js`:** Implement `spawnProcess`, `streamProcess` (with proper UTF-8 `StringDecoder`), `stopProcess` (Windows `taskkill /T /F` tree kill + compilation process tracking), and concurrency-safe cleanup.
4. **Create `src/detection/languageDetector.js` & `src/detection/runtimeDetector.js`:** Move language detection and convert tool discovery to async (`execFile` / `PATH` scan), fixing the `findWorkingPython()` `"python"` fallback bug, MSYS2 Python path, and JDK version sorting.
5. **Create `src/adapters/` (`baseAdapter.js`, `cAdapter.js`, `cppAdapter.js`, `javaAdapter.js`, `pythonAdapter.js`) & `src/core/adapterRegistry.js`:** Deduplicate C/C++ build-and-run logic and isolate language-specific logic.
6. **Create `src/core/executionManager.js` & `src/extension.js`:** Wire `executeSmartF5` with concurrency lock, `uri.scheme === "file"` check, and save-result verification.
7. **Update `package.json` metadata & keybinding context:** Fix `repository.url`, refine `smart-f5.stop` `when` clause, and verify `vsce package --no-dependencies` builds cleanly.
8. **Verify in VS Code:** Run unit tests and manually test C, C++, Java, Python run/stop and `Smart F5: Detect Installed Compilers & Tools` on Windows.
