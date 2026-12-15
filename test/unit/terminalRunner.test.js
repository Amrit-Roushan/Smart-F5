const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const extension = require("../../extension");
const {
    TerminalRunner,
    detectShellKind,
    quoteForShell,
    buildTerminalCommand
} = require("../../src/terminal/terminalRunner");
const { ExecutionManager } = require("../../src/core/executionManager");
const { ProcessManager } = require("../../src/core/processManager");
const { ToolDetector } = require("../../src/detection/toolDetector");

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
            uri: { scheme: "file" },
            save: async () => true
        }
    };
}

test("terminalRunner: shell detection and safe command quoting across shells", () => {
    assert.equal(detectShellKind("C:\\Program Files\\PowerShell\\7\\pwsh.exe", "win32"), "powershell");
    assert.equal(detectShellKind("C:\\Windows\\System32\\cmd.exe", "win32"), "cmd");
    assert.equal(detectShellKind("/bin/bash", "linux"), "posix");
    assert.equal(detectShellKind("/usr/bin/fish", "linux"), "fish");

    assert.equal(quoteForShell("C:\\My App\\O'Neil.exe", "powershell"), "'C:\\My App\\O''Neil.exe'");
    assert.equal(quoteForShell("C:\\My App\\main.exe", "cmd"), '"C:\\My App\\main.exe"');
    assert.equal(quoteForShell("/tmp/it's a test/app", "posix"), "'/tmp/it'\\''s a test/app'");

    assert.equal(
        buildTerminalCommand("C:\\My Dir\\python.exe", ["-u", "C:\\My Dir\\app.py"], { shellKind: "powershell" }),
        "& 'C:\\My Dir\\python.exe' '-u' 'C:\\My Dir\\app.py'"
    );
    assert.equal(
        buildTerminalCommand("C:\\My Dir\\app.exe", [], { shellKind: "cmd" }),
        '"C:\\My Dir\\app.exe"'
    );
    assert.equal(
        buildTerminalCommand("/usr/bin/python3", ["-u", "/home/user/my script.py"], { shellKind: "posix" }),
        "'/usr/bin/python3' '-u' '/home/user/my script.py'"
    );
});

test("terminalRunner: mode selection keeps Output Channel as default when runInTerminal is false", async () => {
    mock.reset();
    mock.state.configs.smartF5.runInTerminal = false;

    const pm = new ProcessManager();
    let streamingCalled = false;
    pm.runStreaming = async () => {
        streamingCalled = true;
        return { code: 0, stopped: false };
    };

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => "C:\\Python312\\python.exe";

    const tr = new TerminalRunner();
    const em = new ExecutionManager({
        outputChannel: mock.outputChannel,
        processManager: pm,
        toolDetector: detector,
        terminalRunner: tr
    });

    try {
        mock.state.activeTextEditor = createEditor("C:\\temp\\app.py", "python");
        await em.runActiveFile();

        assert.equal(streamingCalled, true);
        assert.equal(mock.state.terminals.length, 0);
    } finally {
        tr.dispose();
    }
});

test("terminalRunner: routes C, C++, Java, and Python runtime to Integrated Terminal when runInTerminal is true", async () => {
    mock.reset();
    mock.state.configs.smartF5.runInTerminal = true;

    const pm = new ProcessManager();
    const compileCalls = [];
    let streamingCalled = false;
    pm.runBuffered = async (cmd, args) => {
        compileCalls.push({ cmd, args });
        return { code: 0, stdout: "", stderr: "", stopped: false };
    };
    pm.runStreaming = async () => {
        streamingCalled = true;
        return { code: 0, stopped: false };
    };

    const workDir = process.platform === "win32" ? "C:\\work" : "/tmp/smart-f5-work";
    const gccDir = process.platform === "win32" ? "C:\\msys64\\ucrt64\\bin" : "/usr/local/gcc/bin";
    const gppDir = process.platform === "win32" ? "C:\\msys64\\ucrt64\\bin" : "/usr/local/gpp/bin";
    const javaBinDir = process.platform === "win32" ? "C:\\Java\\bin" : "/usr/lib/jvm/jdk-21/bin";
    const pyExe = process.platform === "win32" ? "C:\\Python312\\python.exe" : "/usr/bin/python3";
    const gccExe = path.join(gccDir, process.platform === "win32" ? "gcc.exe" : "gcc");
    const gppExe = path.join(gppDir, process.platform === "win32" ? "g++.exe" : "g++");
    const javacExe = path.join(javaBinDir, process.platform === "win32" ? "javac.exe" : "javac");
    const javaExe = path.join(javaBinDir, process.platform === "win32" ? "java.exe" : "java");

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingCCompiler = async () => gccExe;
    detector.findWorkingCppCompiler = async () => gppExe;
    detector.findWorkingJavaJdk = async () => ({
        folder: "jdk-21",
        javac: javacExe,
        java: javaExe
    });
    detector.findWorkingPython = async () => pyExe;

    const tr = new TerminalRunner();
    const em = new ExecutionManager({
        outputChannel: mock.outputChannel,
        processManager: pm,
        toolDetector: detector,
        terminalRunner: tr
    });

    try {
        // C
        mock.state.activeTextEditor = createEditor(path.join(workDir, "prog.c"), "c");
        await em.runActiveFile();
        assert.equal(compileCalls.length, 1);
        assert.equal(mock.state.terminals.length, 1);
        assert.deepEqual(mock.state.terminals[0].shownArgs, [false]);
        const expectedProg = path.join(workDir, process.platform === "win32" ? "prog.exe" : "prog");
        assert.equal(mock.state.terminals[0].sentTexts[0].text, `& '${expectedProg}'`);
        assert.equal(mock.state.terminals[0].sentTexts[0].addNewLine, true);
        const termEnv = mock.state.terminals[0].options.env;
        const pathKey = Object.keys(termEnv).find((k) => k.toLowerCase() === "path");
        assert.ok(pathKey, "Expected PATH/Path key in terminal environment");
        assert.ok(termEnv[pathKey].includes(gccDir));

        // C++ (disposes previous terminal so no duplicates remain)
        mock.state.activeTextEditor = createEditor(path.join(workDir, "main.cpp"), "cpp");
        await em.runActiveFile();
        assert.equal(compileCalls.length, 2);
        assert.equal(mock.state.terminals.length, 2);
        assert.equal(mock.state.terminals[0].disposed, true);
        assert.equal(mock.state.terminals[1].disposed, false);
        const expectedCpp = path.join(workDir, process.platform === "win32" ? "main.exe" : "main");
        assert.equal(mock.state.terminals[1].sentTexts[0].text, `& '${expectedCpp}'`);

        // Java
        mock.state.activeTextEditor = createEditor(path.join(workDir, "Main.java"), "java");
        await em.runActiveFile();
        assert.equal(compileCalls.length, 3);
        assert.equal(mock.state.terminals[1].disposed, true);
        assert.equal(
            mock.state.terminals[2].sentTexts[0].text,
            `& '${javaExe}' '-cp' '${workDir}' 'Main'`
        );

        // Python
        const pyScript = path.join(workDir, "script.py");
        mock.state.activeTextEditor = createEditor(pyScript, "python");
        await em.runActiveFile();
        assert.equal(mock.state.terminals[2].disposed, true);
        assert.equal(
            mock.state.terminals[3].sentTexts[0].text,
            `& '${pyExe}' '-u' '${pyScript}'`
        );

        assert.equal(streamingCalled, false);
    } finally {
        tr.dispose();
    }
});

test("terminalRunner: compilation failure keeps errors in Output Channel and does not open terminal", async () => {
    mock.reset();
    mock.state.configs.smartF5.runInTerminal = true;

    const pm = new ProcessManager();
    pm.runBuffered = async () => ({
        code: 1,
        stdout: "",
        stderr: "error: expected ';'",
        stopped: false
    });

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingCppCompiler = async () => "C:\\msys64\\ucrt64\\bin\\g++.exe";

    const tr = new TerminalRunner();
    const em = new ExecutionManager({
        outputChannel: mock.outputChannel,
        processManager: pm,
        toolDetector: detector,
        terminalRunner: tr
    });

    try {
        mock.state.activeTextEditor = createEditor("C:\\work\\broken.cpp", "cpp");
        await em.runActiveFile();

        assert.equal(mock.state.terminals.length, 0);
        assert.match(mock.state.outputLines.join(""), /expected ';'/);
        assert.deepEqual(mock.state.errorMessages, ["Smart F5: Build failed. Check Output Channel."]);
    } finally {
        tr.dispose();
    }
});

test("terminalRunner: Stop closes active terminal and suppresses stale close callbacks", async () => {
    mock.reset();
    mock.state.configs.smartF5.runInTerminal = true;

    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => "C:\\Python312\\python.exe";

    const tr = new TerminalRunner();
    const em = new ExecutionManager({
        outputChannel: mock.outputChannel,
        processManager: pm,
        toolDetector: detector,
        terminalRunner: tr
    });

    try {
        let staleCloseCalled = false;
        const sessionId = pm.beginSession();
        tr.run("C:\\Python312\\python.exe", ["-u", "C:\\work\\app.py"], {
            cwd: "C:\\work",
            sessionId,
            isCurrentSession: (id) => pm.isCurrentSession(id),
            onClose: () => {
                staleCloseCalled = true;
            }
        });

        assert.equal(tr.hasActiveTerminal(), true);
        const stopped = await em.stop();
        assert.equal(stopped, true);
        assert.equal(tr.hasActiveTerminal(), false);
        assert.equal(mock.state.terminals[0].disposed, true);
        assert.equal(staleCloseCalled, false);
        assert.match(mock.state.outputLines.join(""), /\[Smart F5\] Process stopped\./);
    } finally {
        tr.dispose();
    }
});

test("terminalRunner: stale terminal close event cannot affect a newer session", () => {
    mock.reset();
    const tr = new TerminalRunner();
    let currentSession = 1;
    const closedSessions = [];

    try {
        tr.run("python", ["a.py"], {
            sessionId: 1,
            isCurrentSession: (id) => id === currentSession,
            onClose: (code) => closedSessions.push(`1:${code}`)
        });
        const firstTerminal = mock.state.terminals[0];

        currentSession = 2;
        tr.run("python", ["b.py"], {
            sessionId: 2,
            isCurrentSession: (id) => id === currentSession,
            onClose: (code) => closedSessions.push(`2:${code}`)
        });
        const secondTerminal = mock.state.terminals[1];

        // Simulate late close event on firstTerminal
        for (const listener of [...mock.state.terminalCloseListeners]) {
            listener(firstTerminal);
        }
        assert.deepEqual(closedSessions, []);
        assert.equal(tr.hasActiveTerminal(), true);

        // Now close secondTerminal with exitStatus
        secondTerminal.exitStatus = { code: 0 };
        for (const listener of [...mock.state.terminalCloseListeners]) {
            listener(secondTerminal);
        }
        assert.deepEqual(closedSessions, ["2:0"]);
        assert.equal(tr.hasActiveTerminal(), false);
    } finally {
        tr.dispose();
    }
});

test("terminalRunner: extension deactivation disposes active terminal and event subscription", async () => {
    mock.reset();
    mock.state.configs.smartF5.runInTerminal = true;

    const context = { subscriptions: [] };
    extension.activate(context);
    assert.equal(mock.state.terminalCloseListeners.size, 1);

    // Simulate active terminal created by extension's terminalRunner
    const tr = context.subscriptions.find((s) => typeof s.hasActiveTerminal === "function");
    assert.ok(tr);
    tr.run("python", ["-u", "app.py"], { sessionId: 1 });
    assert.equal(tr.hasActiveTerminal(), true);

    await extension.deactivate();
    assert.equal(tr.hasActiveTerminal(), false);
    assert.equal(mock.state.terminals[0].disposed, true);
    assert.equal(mock.state.terminalCloseListeners.size, 0);
});

test("terminalRunner: cmd.exe quoting handles spaces, metacharacters, percent signs, and rejects unsafe quotes", () => {
    assert.equal(quoteForShell("C:\\My Dir\\app.exe", "cmd"), '"C:\\My Dir\\app.exe"');
    assert.equal(quoteForShell("a&b|c<d>e(f)^g", "cmd"), '"a&b|c<d>e(f)^g"');
    assert.equal(
        quoteForShell("C:\\tmp\\%PATH%\\app.exe", "cmd"),
        '"C:\\tmp\\\\"^%"PATH"^%"\\app.exe"'
    );
    assert.equal(quoteForShell("C:\\trailing\\", "cmd"), '"C:\\trailing\\\\"');
    assert.equal(quoteForShell("", "cmd"), '""');

    assert.throws(
        () => quoteForShell('bad"quote', "cmd"),
        /Cannot safely quote argument containing '"' for cmd\.exe/
    );
    assert.throws(
        () => quoteForShell("line1\nline2", "cmd"),
        /Cannot safely quote argument containing control characters/
    );
});

test("terminalRunner: real cmd.exe round-trip preserves percent-delimited text, spaces, and metacharacters", { timeout: 5000 }, (t) => {
    if (process.platform !== "win32") {
        t.skip("Windows-only cmd.exe round-trip test");
        return;
    }

    const cp = require("node:child_process");
    const testArgs = [
        "-e",
        "console.log(JSON.stringify(process.argv.slice(1)))",
        "C:\\tmp\\%PATH%\\file with spaces.txt",
        "a&b|c<d>e(f)^g"
    ];
    const cmdLine = buildTerminalCommand(process.execPath, testArgs, { shellKind: "cmd" });
    const out = cp.execFileSync("cmd.exe", ["/d", "/s", "/c", `"${cmdLine}"`], {
        encoding: "utf8",
        windowsVerbatimArguments: true
    });

    assert.deepEqual(JSON.parse(out.trim()), [
        "C:\\tmp\\%PATH%\\file with spaces.txt",
        "a&b|c<d>e(f)^g"
    ]);
});

test("terminalRunner: extraPath prepends to existing PATH/Path without overwriting prior entries", () => {
    mock.reset();
    const tr = new TerminalRunner({
        getEnv: () => ({ Path: "C:\\Windows\\System32;C:\\Tools" })
    });

    try {
        tr.run("C:\\msys64\\ucrt64\\bin\\main.exe", [], {
            cwd: "C:\\work",
            extraPath: "C:\\msys64\\ucrt64\\bin",
            sessionId: 1
        });

        assert.equal(mock.state.terminals.length, 1);
        const env = mock.state.terminals[0].options.env;
        assert.equal(
            env.Path,
            `C:\\msys64\\ucrt64\\bin${path.delimiter}C:\\Windows\\System32;C:\\Tools`
        );
        assert.equal(env.PATH, undefined);
    } finally {
        tr.dispose();
    }
});

test("terminalRunner: real PowerShell round-trip preserves spaces, single quotes, percent signs, and metacharacters", { timeout: 5000 }, (t) => {
    if (process.platform !== "win32") {
        t.skip("Windows-only PowerShell round-trip test");
        return;
    }

    const cp = require("node:child_process");
    const testArgs = [
        "-e",
        "console.log(JSON.stringify(process.argv.slice(1)))",
        "C:\\tmp\\%PATH%\\O'Neil file.txt",
        "$env:PATH;a&b|c<d>e(f)^g"
    ];
    const cmdLine = buildTerminalCommand(process.execPath, testArgs, { shellKind: "powershell" });
    const out = cp.execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", cmdLine],
        { encoding: "utf8" }
    );

    assert.deepEqual(JSON.parse(out.trim()), [
        "C:\\tmp\\%PATH%\\O'Neil file.txt",
        "$env:PATH;a&b|c<d>e(f)^g"
    ]);
});
