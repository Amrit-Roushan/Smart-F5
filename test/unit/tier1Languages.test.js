const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const { ExecutionManager } = require("../../src/core/executionManager");
const { ProcessManager } = require("../../src/core/processManager");
const { ToolDetector, detectLanguage } = require("../../src/detection/toolDetector");
const { TerminalRunner } = require("../../src/terminal/terminalRunner");
const { ConfigManager } = require("../../src/config/configManager");
const { isSupportedEditor } = require("../../src/ui/statusBar");

test.after(() => {
    mock.restore();
});

function createEditor(filePath, languageId) {
    return {
        document: {
            isUntitled: false,
            isDirty: false,
            fileName: filePath,
            languageId,
            uri: { scheme: "file", fsPath: filePath },
            save: async () => true
        }
    };
}

test("Tier 1: detectLanguage and statusBar recognize JS, TS, Go, and Rust extensions", () => {
    const cases = [
        [".js", "plaintext", "javascript"],
        [".mjs", "plaintext", "javascript"],
        [".cjs", "plaintext", "javascript"],
        [".ts", "plaintext", "typescript"],
        [".mts", "plaintext", "typescript"],
        [".cts", "plaintext", "typescript"],
        [".go", "plaintext", "go"],
        [".rs", "plaintext", "rust"],
        [".txt", "javascript", "javascript"],
        [".txt", "typescript", "typescript"],
        [".txt", "go", "go"],
        [".txt", "rust", "rust"]
    ];

    for (const [ext, langId, expected] of cases) {
        assert.equal(detectLanguage(langId, ext), expected);
        assert.equal(isSupportedEditor(createEditor(`C:\\work\\file${ext}`, langId)), true);
    }
});

test("Tier 1: ConfigManager returns empty defaults for new tool paths and argument arrays", () => {
    mock.reset();
    const cm = new ConfigManager();
    const cfg = cm.getExecutionConfig(createEditor("C:\\work\\app.ts", "typescript").document);

    assert.equal(cfg.tools.nodePath, "");
    assert.equal(cfg.tools.typescriptRunnerPath, "");
    assert.equal(cfg.tools.goPath, "");
    assert.equal(cfg.tools.rustCompilerPath, "");
    assert.deepEqual(cfg.args.nodeArgs, []);
    assert.deepEqual(cfg.args.typescriptArgs, []);
    assert.deepEqual(cfg.args.goArgs, []);
    assert.deepEqual(cfg.args.rustCompilerArgs, []);
});

test("Tier 1: invalid configured tool paths report errors and do not fall back to auto-detection", async () => {
    mock.reset();
    const pm = new ProcessManager();
    let ran = false;
    pm.runStreaming = async () => {
        ran = true;
        return { code: 0, stopped: false };
    };
    pm.runBuffered = async () => {
        ran = true;
        return { code: 0, stdout: "", stderr: "", stopped: false };
    };

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    const invalidCases = [
        ["nodePath", "C:\\bad\\node.exe", "C:\\work\\a.js", "javascript", /Node\.js Runtime/],
        ["typescriptRunnerPath", "C:\\bad\\tsx", "C:\\work\\a.ts", "typescript", /TypeScript Runner/],
        ["goPath", "C:\\bad\\go.exe", "C:\\work\\a.go", "go", /Go Toolchain/],
        ["rustCompilerPath", "C:\\bad\\rustc.exe", "C:\\work\\a.rs", "rust", /Rust Compiler/]
    ];

    for (const [key, badPath, file, lang, expectedErr] of invalidCases) {
        mock.reset();
        mock.state.configs.smartF5[key] = badPath;
        mock.state.activeTextEditor = createEditor(file, lang);
        await em.runActiveFile();
        assert.equal(ran, false);
        assert.equal(mock.state.errorMessages.length, 1);
        assert.match(mock.state.errorMessages[0], expectedErr);
    }
});

test("Tier 1: argument ordering, Rust buildOutputDir, and Output Channel vs Integrated Terminal modes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-tier1-"));
    try {
        mock.reset();
        mock.state.workspaceFolders = [{ uri: { fsPath: tmpDir } }];
        mock.state.configs.smartF5 = {
            saveBeforeRun: false,
            runInTerminal: false,
            nodeArgs: ["--no-warnings"],
            typescriptArgs: ["--tsconfig", "tsconfig.json"],
            goArgs: ["-race"],
            rustCompilerArgs: ["-O"],
            buildOutputDir: path.join("${workspaceFolder}", "bin")
        };

        const buffered = [];
        const streaming = [];
        const pm = new ProcessManager();
        pm.runBuffered = async (cmd, args, opts) => {
            buffered.push({ cmd, args, opts });
            return { code: 0, stdout: "", stderr: "", stopped: false };
        };
        pm.runStreaming = async (cmd, args, opts) => {
            streaming.push({ cmd, args, opts });
            return { code: 0, stopped: false };
        };

        const detector = new ToolDetector({ isExecutableWorking: async () => false });
        detector.findWorkingNode = async () => "C:\\Program Files\\nodejs\\node.exe";
        detector.findWorkingTypeScriptRunner = async () => "C:\\tools\\tsx";
        detector.findWorkingGo = async () => "C:\\Go\\bin\\go.exe";
        detector.findWorkingRustCompiler = async () => "C:\\cargo\\bin\\rustc.exe";

        const tr = new TerminalRunner();
        const em = new ExecutionManager({
            outputChannel: mock.outputChannel,
            processManager: pm,
            toolDetector: detector,
            terminalRunner: tr
        });

        const jsFile = path.join(tmpDir, "app.mjs");
        const tsFile = path.join(tmpDir, "app.mts");
        const goFile = path.join(tmpDir, "main.go");
        const rsFile = path.join(tmpDir, "main.rs");
        const expectedRustExe = path.join(tmpDir, "bin", process.platform === "win32" ? "main.exe" : "main");

        // Output Channel mode
        mock.state.activeTextEditor = createEditor(jsFile, "javascript");
        await em.runActiveFile();
        assert.deepEqual(streaming[0].args, ["--no-warnings", jsFile]);

        mock.state.activeTextEditor = createEditor(tsFile, "typescript");
        await em.runActiveFile();
        assert.deepEqual(streaming[1].args, ["--tsconfig", "tsconfig.json", tsFile]);

        mock.state.activeTextEditor = createEditor(goFile, "go");
        await em.runActiveFile();
        assert.deepEqual(streaming[2].args, ["run", "-race", goFile]);

        mock.state.activeTextEditor = createEditor(rsFile, "rust");
        await em.runActiveFile();
        assert.deepEqual(buffered[0].args, [rsFile, "-o", expectedRustExe, "-O"]);
        assert.equal(streaming[3].cmd, expectedRustExe);

        // Integrated Terminal mode
        mock.state.configs.smartF5.runInTerminal = true;
        mock.state.activeTextEditor = createEditor(goFile, "go");
        await em.runActiveFile();
        assert.equal(mock.state.terminals.length, 1);
        assert.match(mock.state.terminals[0].sentTexts[0].text, /go\.exe' 'run' '-race'/);

        mock.state.activeTextEditor = createEditor(rsFile, "rust");
        await em.runActiveFile();
        assert.equal(mock.state.terminals.length, 2);
        assert.equal(mock.state.terminals[0].disposed, true);
        assert.match(mock.state.terminals[1].sentTexts[0].text, /bin[\\/]main/);

        tr.dispose();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 1: Stop during Rust compilation cancels build and prevents execution", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingRustCompiler = async () => "C:\\cargo\\bin\\rustc.exe";

    let resolveCompile = null;
    let runCalled = false;
    pm.runBuffered = () => new Promise((res) => { resolveCompile = res; });
    pm.stopActiveProcess = async () => {
        if (!resolveCompile) return false;
        resolveCompile({ code: 1, stdout: "", stderr: "", stopped: true });
        return true;
    };
    pm.runStreaming = async () => {
        runCalled = true;
        return { code: 0, stopped: false };
    };

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\work\\main.rs", "rust");

    const runPromise = em.runActiveFile();
    await new Promise((r) => setImmediate(r));

    const stopped = await em.stop();
    assert.equal(stopped, true);
    await runPromise;
    assert.equal(runCalled, false);
});

test("Tier 1: live Node.js execution for .js, .mjs, and .cjs files", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-node-live-"));
    try {
        mock.reset();
        const pm = new ProcessManager();
        const detector = new ToolDetector();
        const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

        for (const [name, code] of [
            ["hello.js", "console.log('LIVE_JS_OK');"],
            ["hello.mjs", "console.log('LIVE_MJS_OK');"],
            ["hello.cjs", "console.log('LIVE_CJS_OK');"]
        ]) {
            mock.reset();
            const f = path.join(tmpDir, name);
            fs.writeFileSync(f, code);
            mock.state.activeTextEditor = createEditor(f, "javascript");
            await em.runActiveFile();
            const out = mock.state.outputLines.join("");
            assert.match(out, /Process exited with code 0\./);
            assert.match(out, /LIVE_(JS|MJS|CJS)_OK/);
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 1 Windows shims: findInPath discovers .cmd and .bat when includeBatchShims is enabled", () => {
    const platform = require("../../src/utils/platform");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-shims & dir-"));
    try {
        const tsxCmd = path.join(tmpDir, "tsx.cmd");
        const tsNodeBat = path.join(tmpDir, "ts-node.bat");
        fs.writeFileSync(tsxCmd, "@echo off\r\n");
        fs.writeFileSync(tsNodeBat, "@echo off\r\n");

        assert.deepEqual(
            platform.findInPath("tsx", { PATH: tmpDir }, "win32", { includeBatchShims: true }),
            [tsxCmd]
        );
        assert.deepEqual(
            platform.findInPath("ts-node", { PATH: tmpDir }, "win32", { includeBatchShims: true }),
            [tsNodeBat]
        );
        // POSIX preserves direct executable lookup without .cmd/.bat
        assert.deepEqual(
            platform.findInPath("tsx", { PATH: tmpDir }, "linux", { includeBatchShims: true }),
            []
        );
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 1 Windows shims: resolveSpawnInvocation preserves POSIX direct execution", () => {
    const { resolveSpawnInvocation } = require("../../src/core/processManager");
    const posix = resolveSpawnInvocation("/usr/local/bin/tsx", ["--no-cache", "app.ts"], "linux");
    assert.equal(posix.file, "/usr/local/bin/tsx");
    assert.deepEqual(posix.args, ["--no-cache", "app.ts"]);
    assert.deepEqual(posix.extraSpawnOpts, {});
});

test("Tier 1 Windows shims: live .cmd shim validation, Output Channel, Integrated Terminal, and invalid shim handling", { timeout: 10000 }, async (t) => {
    if (process.platform !== "win32") {
        t.skip("Windows-only .cmd shim test");
        return;
    }

    const { isWorkingExecutableAsync } = require("../../src/detection/toolDetector");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5 cmd & shim-"));
    try {
        // Create a real .cmd shim that handles `--version` and forwards args to node.exe
        const goodShim = path.join(tmpDir, "tsx.cmd");
        const badShim = path.join(tmpDir, "broken.cmd");
        const runnerJs = path.join(tmpDir, "fake-tsx.js");
        const scriptFile = path.join(tmpDir, "hello & world.ts");

        fs.writeFileSync(
            runnerJs,
            "const args = process.argv.slice(2);\n" +
            "if (args.includes('--version')) { console.log('tsx v0.0.0-shim'); process.exit(0); }\n" +
            "console.log('SHIM_ARGS=' + JSON.stringify(args));\n"
        );
        fs.writeFileSync(
            goodShim,
            `@echo off\r\n"${process.execPath}" "${runnerJs}" %*\r\n`
        );
        fs.writeFileSync(badShim, "@echo off\r\nexit /b 1\r\n");
        fs.writeFileSync(scriptFile, "console.log('ts');\n");

        assert.equal(await isWorkingExecutableAsync(goodShim, ["--version"]), true);
        assert.equal(await isWorkingExecutableAsync(badShim, ["--version"]), false);

        mock.reset();
        const pm = new ProcessManager();
        const detector = new ToolDetector({ isExecutableWorking: isWorkingExecutableAsync });
        const tr = new TerminalRunner();
        const em = new ExecutionManager({
            outputChannel: mock.outputChannel,
            processManager: pm,
            toolDetector: detector,
            terminalRunner: tr
        });

        try {
            // 1. Configured working .cmd shim in Output Channel mode
            mock.state.configs.smartF5 = {
                saveBeforeRun: false,
                runInTerminal: false,
                typescriptRunnerPath: goodShim,
                typescriptArgs: ["--flag", "a&b"]
            };
            mock.state.activeTextEditor = createEditor(scriptFile, "typescript");
            await em.runActiveFile();

            const out = mock.state.outputLines.join("");
            assert.match(out, /Process exited with code 0\./);
            assert.match(out, /SHIM_ARGS=\["--flag","a&b",/);
            assert.match(out, /hello & world\.ts/);

            // 2. Configured working .cmd shim in Integrated Terminal mode
            mock.reset();
            mock.state.configs.smartF5 = {
                saveBeforeRun: false,
                runInTerminal: true,
                typescriptRunnerPath: goodShim,
                typescriptArgs: ["--flag", "a&b"]
            };
            mock.state.activeTextEditor = createEditor(scriptFile, "typescript");
            await em.runActiveFile();
            assert.equal(mock.state.terminals.length, 1);
            assert.match(mock.state.terminals[0].sentTexts[0].text, /tsx\.cmd' '--flag' 'a&b'/);

            // 3. Configured failing .cmd shim reports invalid path cleanly
            mock.reset();
            mock.state.configs.smartF5 = {
                saveBeforeRun: false,
                runInTerminal: false,
                typescriptRunnerPath: badShim
            };
            mock.state.activeTextEditor = createEditor(scriptFile, "typescript");
            await em.runActiveFile();
            assert.equal(mock.state.errorMessages.length, 1);
            assert.match(mock.state.errorMessages[0], /Configured TypeScript Runner path is invalid/);
        } finally {
            tr.dispose();
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 1 live toolchain: TypeScript execution with real tsx/ts-node when installed", { timeout: 15000 }, async (t) => {
    const detector = new ToolDetector();
    const tsRunner = await detector.findWorkingTypeScriptRunner(true);
    if (!tsRunner) {
        t.skip("tsx/ts-node not installed on host");
        return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5 ts live-"));
    const pm = new ProcessManager();
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    try {
        mock.reset();
        const tsFile = path.join(tmpDir, "hello ts.ts");
        fs.writeFileSync(tsFile, "const msg: string = 'LIVE_TS_OK';\nconsole.log(msg);\n");
        mock.state.activeTextEditor = createEditor(tsFile, "typescript");

        await em.runActiveFile();
        const out = mock.state.outputLines.join("");
        assert.match(out, /LIVE_TS_OK/);
        assert.match(out, /Process exited with code 0\./);
    } finally {
        await em.stop({ silent: true });
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 1 live toolchain: Go single-file execution when go is installed", { timeout: 15000 }, async (t) => {
    const detector = new ToolDetector();
    const goExe = await detector.findWorkingGo(true);
    if (!goExe) {
        t.skip("Go toolchain (go) not installed on host");
        return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-go-live-"));
    const pm = new ProcessManager();
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    try {
        mock.reset();
        const goFile = path.join(tmpDir, "main.go");
        fs.writeFileSync(goFile, 'package main\nimport "fmt"\nfunc main() { fmt.Println("LIVE_GO_OK") }\n');
        mock.state.activeTextEditor = createEditor(goFile, "go");

        await em.runActiveFile();
        const out = mock.state.outputLines.join("");
        assert.match(out, /LIVE_GO_OK/);
        assert.match(out, /Process exited with code 0\./);
    } finally {
        await em.stop({ silent: true });
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 1 live toolchain: Rust single-file compilation & execution with buildOutputDir when rustc is installed", { timeout: 20000 }, async (t) => {
    const detector = new ToolDetector();
    const rustc = await detector.findWorkingRustCompiler(true);
    if (!rustc) {
        t.skip("Rust compiler (rustc) not installed on host");
        return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-rust-live-"));
    const pm = new ProcessManager();
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    try {
        mock.reset();
        mock.state.workspaceFolders = [{ uri: { fsPath: tmpDir } }];
        mock.state.configs.smartF5.buildOutputDir = path.join("${workspaceFolder}", "out");

        const rsFile = path.join(tmpDir, "main.rs");
        fs.writeFileSync(rsFile, 'fn main() { println!("LIVE_RUST_OK"); }\n');
        mock.state.activeTextEditor = createEditor(rsFile, "rust");

        await em.runActiveFile();
        const out = mock.state.outputLines.join("");
        const expectedBin = path.join(tmpDir, "out", process.platform === "win32" ? "main.exe" : "main");
        assert.equal(fs.existsSync(expectedBin), true);
        assert.match(out, /LIVE_RUST_OK/);
        assert.match(out, /Process exited with code 0\./);
    } finally {
        await em.stop({ silent: true });
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
