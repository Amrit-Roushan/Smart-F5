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

test("Tier 2: detectLanguage and statusBar recognize C#, PHP, Kotlin, Swift, Ruby, R, and Dart", () => {
    const cases = [
        [".cs", "plaintext", "csharp"],
        [".php", "plaintext", "php"],
        [".kt", "plaintext", "kotlin"],
        [".kts", "plaintext", "kotlin"],
        [".swift", "plaintext", "swift"],
        [".rb", "plaintext", "ruby"],
        [".r", "plaintext", "r"],
        [".R", "plaintext", "r"],
        [".dart", "plaintext", "dart"],
        [".txt", "csharp", "csharp"],
        [".txt", "php", "php"],
        [".txt", "kotlin", "kotlin"],
        [".txt", "swift", "swift"],
        [".txt", "ruby", "ruby"],
        [".txt", "r", "r"],
        [".txt", "dart", "dart"]
    ];

    for (const [ext, langId, expected] of cases) {
        assert.equal(detectLanguage(langId, ext), expected);
        assert.equal(isSupportedEditor(createEditor(`file${ext}`, langId)), true);
    }
});

test("Tier 2: invalid configured tool paths report errors and do not fall back to auto-detection", async () => {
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
        ["dotnetPath", "/bad/dotnet", "a.cs", "csharp", /\.NET SDK/],
        ["phpPath", "/bad/php", "a.php", "php", /PHP Runtime/],
        ["kotlinCompilerPath", "/bad/kotlinc", "a.kt", "kotlin", /Kotlin Compiler/],
        ["swiftPath", "/bad/swift", "a.swift", "swift", /Swift Toolchain/],
        ["rubyPath", "/bad/ruby", "a.rb", "ruby", /Ruby Interpreter/],
        ["rscriptPath", "/bad/Rscript", "a.r", "r", /R Runtime/],
        ["dartPath", "/bad/dart", "a.dart", "dart", /Dart SDK/]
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

test("Tier 2: C# reports clear error when .NET SDK major version is below 10", async () => {
    mock.reset();
    const pm = new ProcessManager();
    let streamed = false;
    pm.runBuffered = async () => ({ code: 0, stdout: "9.0.102\n", stderr: "", stopped: false });
    pm.runStreaming = async () => {
        streamed = true;
        return { code: 0, stopped: false };
    };

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingDotnet = async () => "/usr/bin/dotnet";

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("Program.cs", "csharp");
    await em.runActiveFile();

    assert.equal(streamed, false);
    assert.equal(mock.state.errorMessages.length, 1);
    assert.match(mock.state.errorMessages[0], /requires \.NET 10\+ SDK \(detected 9\.0\.102\)/);
});

test("Tier 2: argument ordering, Kotlin JAR/script & buildOutputDir, and Output Channel vs Terminal modes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-tier2-"));
    try {
        mock.reset();
        mock.state.workspaceFolders = [{ uri: { fsPath: tmpDir } }];
        mock.state.configs.smartF5 = {
            saveBeforeRun: false,
            runInTerminal: false,
            csharpArgs: ["--no-restore"],
            phpArgs: ["-d", "display_errors=1"],
            kotlinCompilerArgs: ["-nowarn"],
            swiftArgs: ["-O"],
            rubyArgs: ["-w"],
            rArgs: ["--vanilla"],
            dartArgs: ["--enable-asserts"],
            buildOutputDir: path.join("${workspaceFolder}", "out")
        };

        const buffered = [];
        const streaming = [];
        const pm = new ProcessManager();
        pm.runBuffered = async (cmd, args, opts) => {
            buffered.push({ cmd, args, opts });
            if (args[0] === "--version") {
                return { code: 0, stdout: "10.0.100\n", stderr: "", stopped: false };
            }
            return { code: 0, stdout: "", stderr: "", stopped: false };
        };
        pm.runStreaming = async (cmd, args, opts) => {
            streaming.push({ cmd, args, opts });
            return { code: 0, stopped: false };
        };

        const detector = new ToolDetector({ isExecutableWorking: async () => false });
        detector.findWorkingDotnet = async () => "/usr/bin/dotnet";
        detector.findWorkingPhp = async () => "/usr/bin/php";
        detector.findWorkingKotlinCompiler = async () => "/usr/bin/kotlinc";
        detector.findWorkingJavaJdk = async () => ({ folder: "jdk", javac: "/usr/bin/javac", java: "/usr/bin/java" });
        detector.findWorkingSwift = async () => "/usr/bin/swift";
        detector.findWorkingRuby = async () => "/usr/bin/ruby";
        detector.findWorkingRscript = async () => "/usr/bin/Rscript";
        detector.findWorkingDart = async () => "/usr/bin/dart";

        const tr = new TerminalRunner();
        const em = new ExecutionManager({
            outputChannel: mock.outputChannel,
            processManager: pm,
            toolDetector: detector,
            terminalRunner: tr
        });

        const csFile = path.join(tmpDir, "App.cs");
        const phpFile = path.join(tmpDir, "index.php");
        const ktFile = path.join(tmpDir, "Main.kt");
        const ktsFile = path.join(tmpDir, "script.kts");
        const swiftFile = path.join(tmpDir, "main.swift");
        const rbFile = path.join(tmpDir, "app.rb");
        const rFile = path.join(tmpDir, "calc.R");
        const dartFile = path.join(tmpDir, "main.dart");
        const expectedJar = path.join(tmpDir, "out", "Main.jar");

        mock.state.activeTextEditor = createEditor(csFile, "csharp");
        await em.runActiveFile();
        assert.deepEqual(streaming[0].args, ["run", "--no-restore", csFile]);

        mock.state.activeTextEditor = createEditor(phpFile, "php");
        await em.runActiveFile();
        assert.deepEqual(streaming[1].args, ["-d", "display_errors=1", phpFile]);

        mock.state.activeTextEditor = createEditor(ktFile, "kotlin");
        await em.runActiveFile();
        assert.deepEqual(buffered[1].args, [ktFile, "-include-runtime", "-d", expectedJar, "-nowarn"]);
        assert.deepEqual(streaming[2].args, ["-jar", expectedJar]);

        mock.state.activeTextEditor = createEditor(ktsFile, "kotlin");
        await em.runActiveFile();
        assert.deepEqual(streaming[3].args, ["-script", "-nowarn", ktsFile]);

        mock.state.activeTextEditor = createEditor(swiftFile, "swift");
        await em.runActiveFile();
        assert.deepEqual(streaming[4].args, ["-O", swiftFile]);

        mock.state.activeTextEditor = createEditor(rbFile, "ruby");
        await em.runActiveFile();
        assert.deepEqual(streaming[5].args, ["-w", rbFile]);

        mock.state.activeTextEditor = createEditor(rFile, "r");
        await em.runActiveFile();
        assert.deepEqual(streaming[6].args, ["--vanilla", rFile]);

        mock.state.activeTextEditor = createEditor(dartFile, "dart");
        await em.runActiveFile();
        assert.deepEqual(streaming[7].args, ["run", "--enable-asserts", dartFile]);

        // Integrated Terminal mode spot check (Dart & Kotlin)
        mock.state.configs.smartF5.runInTerminal = true;
        mock.state.activeTextEditor = createEditor(dartFile, "dart");
        await em.runActiveFile();
        assert.equal(mock.state.terminals.length, 1);
        assert.match(mock.state.terminals[0].sentTexts[0].text, /dart' 'run' '--enable-asserts'/);

        tr.dispose();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Tier 2: Stop during Kotlin compilation cancels build and prevents java -jar launch", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingKotlinCompiler = async () => "/usr/bin/kotlinc";
    detector.findWorkingJavaJdk = async () => ({ folder: "jdk", javac: "/usr/bin/javac", java: "/usr/bin/java" });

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
    mock.state.activeTextEditor = createEditor("Main.kt", "kotlin");

    const runPromise = em.runActiveFile();
    await new Promise((r) => setImmediate(r));
    assert.equal(await em.stop(), true);
    await runPromise;
    assert.equal(runCalled, false);
});

test("Tier 2 live toolchain: C# single-file execution when .NET 10+ SDK is installed", { timeout: 30000 }, async (t) => {
    const detector = new ToolDetector();
    const dotnet = await detector.findWorkingDotnet(true);
    if (!dotnet) {
        t.skip("dotnet SDK not installed on host");
        return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-cs-live-"));
    const pm = new ProcessManager();
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    try {
        mock.reset();
        const csFile = path.join(tmpDir, "Hello.cs");
        fs.writeFileSync(csFile, 'Console.WriteLine("LIVE_CSHARP_OK");\n');
        mock.state.activeTextEditor = createEditor(csFile, "csharp");

        await em.runActiveFile();
        const out = mock.state.outputLines.join("");
        if (/error NU1301:/i.test(out)) {
            t.skip("dotnet run requires NuGet restore access (NU1301 on host)");
            return;
        }
        assert.match(out, /LIVE_CSHARP_OK/);
        assert.match(out, /Process exited with code 0\./);
    } finally {
        await em.stop({ silent: true });
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

for (const [label, methodName, ext, langId, code, expectedMarker] of [
    ["PHP", "findWorkingPhp", ".php", "php", "<?php echo \"LIVE_PHP_OK\\n\";", /LIVE_PHP_OK/],
    ["Swift", "findWorkingSwift", ".swift", "swift", 'print("LIVE_SWIFT_OK")', /LIVE_SWIFT_OK/],
    ["Ruby", "findWorkingRuby", ".rb", "ruby", 'puts "LIVE_RUBY_OK"', /LIVE_RUBY_OK/],
    ["R", "findWorkingRscript", ".R", "r", 'cat("LIVE_R_OK\\n")', /LIVE_R_OK/],
    ["Dart", "findWorkingDart", ".dart", "dart", 'void main() { print("LIVE_DART_OK"); }', /LIVE_DART_OK/]
]) {
    test(`Tier 2 live toolchain: ${label} single-file execution when installed`, { timeout: 15000 }, async (t) => {
        const detector = new ToolDetector();
        const exe = await detector[methodName](true);
        if (!exe) {
            t.skip(`${label} toolchain not installed on host`);
            return;
        }

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `smart-f5-${langId}-live-`));
        const pm = new ProcessManager();
        const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

        try {
            mock.reset();
            const srcFile = path.join(tmpDir, `hello${ext}`);
            fs.writeFileSync(srcFile, code + "\n");
            mock.state.activeTextEditor = createEditor(srcFile, langId);

            await em.runActiveFile();
            const out = mock.state.outputLines.join("");
            assert.match(out, expectedMarker);
            assert.match(out, /Process exited with code 0\./);
        } finally {
            await em.stop({ silent: true });
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
}

test("Tier 2 live toolchain: Kotlin single-file compilation & execution when kotlinc + java are installed", { timeout: 30000 }, async (t) => {
    const detector = new ToolDetector();
    const [kotlinc, javaJdk] = await Promise.all([
        detector.findWorkingKotlinCompiler(true),
        detector.findWorkingJavaJdk(true)
    ]);
    if (!kotlinc || !javaJdk) {
        t.skip("Kotlin compiler (kotlinc) or Java runtime not installed on host");
        return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-kt-live-"));
    const pm = new ProcessManager();
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    try {
        mock.reset();
        const ktFile = path.join(tmpDir, "Main.kt");
        fs.writeFileSync(ktFile, 'fun main() { println("LIVE_KOTLIN_OK") }\n');
        mock.state.activeTextEditor = createEditor(ktFile, "kotlin");

        await em.runActiveFile();
        const out = mock.state.outputLines.join("");
        assert.match(out, /LIVE_KOTLIN_OK/);
        assert.match(out, /Process exited with code 0\./);
    } finally {
        await em.stop({ silent: true });
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("ExecutionManager: contains no duplicate method definitions", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../src/core/executionManager.js"), "utf8");
    const methodRegex = /^    (?:async\s+)?([a-zA-Z0-9_]+)\s*\([^)]*\)\s*\{/gm;
    const counts = new Map();
    let match;
    while ((match = methodRegex.exec(src)) !== null) {
        const name = match[1];
        counts.set(name, (counts.get(name) || 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1);
    assert.deepEqual(duplicates, [], `Duplicate methods found: ${JSON.stringify(duplicates)}`);
});
