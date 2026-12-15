const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const {
    ConfigManager,
    resolveVariables,
    resolvePathSetting,
    validateArgArray,
    validateEnvMap
} = require("../../src/config/configManager");
const { ExecutionManager } = require("../../src/core/executionManager");
const { ProcessManager } = require("../../src/core/processManager");
const { ToolDetector } = require("../../src/detection/toolDetector");
const { TerminalRunner } = require("../../src/terminal/terminalRunner");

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

test("ConfigManager: returns expected defaults when settings are unset", () => {
    mock.reset();
    const cm = new ConfigManager();
    const cfg = cm.getExecutionConfig(createEditor("C:\\proj\\src\\main.cpp", "cpp").document);

    assert.equal(cfg.saveBeforeRun, true);
    assert.equal(cfg.runInTerminal, false);
    assert.deepEqual(cfg.tools, {
        cCompilerPath: "",
        cppCompilerPath: "",
        javaCompilerPath: "",
        javaRuntimePath: "",
        pythonPath: "",
        nodePath: "",
        typescriptRunnerPath: "",
        goPath: "",
        rustCompilerPath: "",
        dotnetPath: "",
        phpPath: "",
        kotlinCompilerPath: "",
        swiftPath: "",
        rubyPath: "",
        rscriptPath: "",
        dartPath: ""
    });
    assert.deepEqual(cfg.args, {
        cCppCompilerArgs: [],
        javaCompilerArgs: [],
        pythonArgs: [],
        nodeArgs: [],
        typescriptArgs: [],
        goArgs: [],
        rustCompilerArgs: [],
        csharpArgs: [],
        phpArgs: [],
        kotlinCompilerArgs: [],
        swiftArgs: [],
        rubyArgs: [],
        rArgs: [],
        dartArgs: []
    });
    assert.equal(cfg.buildOutputDir, "");
    assert.deepEqual(cfg.env, {});
    assert.deepEqual(cfg.errors, []);
    assert.deepEqual(cfg.warnings, []);
});

test("ConfigManager: resolves variables and relative paths cleanly", () => {
    const ctx = {
        workspaceFolder: "C:\\workspace",
        fileDirname: "C:\\workspace\\src",
        fileBasenameNoExtension: "app"
    };

    assert.deepEqual(
        resolveVariables("${workspaceFolder}/build/${fileBasenameNoExtension}", ctx),
        { value: "C:\\workspace/build/app", error: null }
    );

    const relToWorkspace = resolvePathSetting("build/${fileBasenameNoExtension}", ctx, "smartF5.buildOutputDir");
    assert.equal(relToWorkspace.error, null);
    assert.equal(relToWorkspace.value, path.resolve("C:\\workspace", "build/app"));

    const relNoWorkspace = resolvePathSetting(
        "out",
        { workspaceFolder: "", fileDirname: "C:\\standalone\\dir", fileBasenameNoExtension: "main" },
        "smartF5.buildOutputDir"
    );
    assert.equal(relNoWorkspace.error, null);
    assert.equal(relNoWorkspace.value, path.resolve("C:\\standalone\\dir", "out"));
});

test("ConfigManager: reports clear error when ${workspaceFolder} is used without an open workspace", () => {
    mock.reset();
    mock.state.workspaceFolders = undefined;
    mock.state.configs.smartF5.buildOutputDir = "${workspaceFolder}/build";

    const cm = new ConfigManager();
    const cfg = cm.getExecutionConfig(createEditor("C:\\standalone\\main.c", "c").document);

    assert.equal(cfg.errors.length, 1);
    assert.match(cfg.errors[0], /\$\{workspaceFolder\}/);
});

test("ConfigManager: validates malformed settings without crashing", () => {
    const ctx = { workspaceFolder: "C:\\ws", fileDirname: "C:\\ws", fileBasenameNoExtension: "a" };

    const badPath = resolvePathSetting(123, ctx, "smartF5.pythonPath");
    assert.equal(badPath.value, "");
    assert.match(badPath.warning, /expected string/);

    const badArgs = validateArgArray(["-O2", 42, null, "-Wall"], "smartF5.cCppCompilerArgs");
    assert.deepEqual(badArgs.value, ["-O2", "-Wall"]);
    assert.match(badArgs.warning, /Ignored 2 non-string/);

    const nonArrayArgs = validateArgArray("-O2", "smartF5.cCppCompilerArgs");
    assert.deepEqual(nonArrayArgs.value, []);
    assert.match(nonArrayArgs.warning, /expected string array/);

    const envRes = validateEnvMap({ GOOD: "1", BAD: 99 }, ctx, "smartF5.env");
    assert.deepEqual(envRes.value, { GOOD: "1" });
    assert.equal(envRes.warnings.length, 1);
});

test("ConfigManager integration: prefers valid configured tool, falls back when empty, errors when invalid", async () => {
    mock.reset();
    const customPy = process.platform === "win32" ? "C:\\custom\\python.exe" : "/custom/python3";
    const autoPy = process.platform === "win32" ? "C:\\auto\\python.exe" : "/auto/python3";
    const missingPy = process.platform === "win32" ? "C:\\missing\\bad-python.exe" : "/missing/bad-python3";
    const workPy = process.platform === "win32" ? "C:\\work\\app.py" : "/work/app.py";

    const pm = new ProcessManager();
    const spawned = [];
    pm.runStreaming = async (cmd, args, opts) => {
        spawned.push({ cmd, args, opts });
        return { code: 0, stopped: false };
    };

    const detector = new ToolDetector({
        isExecutableWorking: async (exe) => exe === customPy || exe === autoPy,
        findInPath: () => [autoPy]
    });

    const em = new ExecutionManager({
        outputChannel: mock.outputChannel,
        processManager: pm,
        toolDetector: detector
    });

    // 1. Valid configured tool preferred over auto-detected
    mock.state.configs.smartF5.pythonPath = customPy;
    mock.state.activeTextEditor = createEditor(workPy, "python");
    await em.runActiveFile();
    assert.equal(spawned[0].cmd, customPy);

    // 2. Empty setting falls back to automatic detection
    mock.reset();
    mock.state.configs.smartF5.pythonPath = "";
    mock.state.activeTextEditor = createEditor(workPy, "python");
    await em.runActiveFile();
    assert.equal(spawned[1].cmd, autoPy);

    // 3. Configured but invalid path reports error clearly and does NOT run auto-detected tool
    mock.reset();
    mock.state.configs.smartF5.pythonPath = missingPy;
    mock.state.activeTextEditor = createEditor(workPy, "python");
    await em.runActiveFile();
    assert.equal(spawned.length, 2);
    assert.equal(mock.state.errorMessages.length, 1);
    assert.match(mock.state.errorMessages[0], /Configured Python Interpreter path is invalid/);
});

test("ConfigManager integration: argument ordering, C/C++ buildOutputDir, Java -d/classpath, and env merging", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-cfg-"));
    try {
        mock.reset();
        mock.state.workspaceFolders = [{ uri: { fsPath: tmpDir } }];
        mock.state.configs.smartF5 = {
            saveBeforeRun: false,
            runInTerminal: false,
            cCppCompilerArgs: ["-O2", "-Wall"],
            javaCompilerArgs: ["-Xlint:all"],
            pythonArgs: ["-B", "-X", "utf8"],
            buildOutputDir: path.join("${workspaceFolder}", "build"),
            env: { SMART_F5_TEST: "hello" }
        };

        const bufferedCalls = [];
        const streamingCalls = [];
        const pm = new ProcessManager();
        pm.runBuffered = async (cmd, args, opts) => {
            bufferedCalls.push({ cmd, args, opts });
            return { code: 0, stdout: "", stderr: "", stopped: false };
        };
        pm.runStreaming = async (cmd, args, opts) => {
            streamingCalls.push({ cmd, args, opts });
            return { code: 0, stopped: false };
        };

        const mockCompilerDir = process.platform === "win32" ? "C:\\msys64\\ucrt64\\bin" : "/usr/local/bin";
        const mockCompiler = path.join(mockCompilerDir, process.platform === "win32" ? "g++.exe" : "g++");
        const detector = new ToolDetector({ isExecutableWorking: async () => false });
        detector.findWorkingCppCompiler = async () => mockCompiler;
        detector.findWorkingJavaJdk = async () => ({
            folder: "jdk-21",
            javac: "C:\\Java\\bin\\javac.exe",
            java: "C:\\Java\\bin\\java.exe"
        });
        detector.findWorkingPython = async () => "C:\\Python312\\python.exe";

        const tr = new TerminalRunner({
            getEnv: () => ({ Path: "C:\\Windows\\System32" })
        });
        const em = new ExecutionManager({
            outputChannel: mock.outputChannel,
            processManager: pm,
            toolDetector: detector,
            terminalRunner: tr
        });

        const expectedBuildDir = path.join(tmpDir, "build");

        // C++ in Output Channel mode
        const cppFile = path.join(tmpDir, "main.cpp");
        mock.state.activeTextEditor = createEditor(cppFile, "cpp");
        await em.runActiveFile();
        assert.deepEqual(bufferedCalls[0].args, [
            "-g",
            cppFile,
            "-o",
            path.join(expectedBuildDir, process.platform === "win32" ? "main.exe" : "main"),
            "-O2",
            "-Wall"
        ]);
        assert.equal(
            streamingCalls[0].cmd,
            path.join(expectedBuildDir, process.platform === "win32" ? "main.exe" : "main")
        );
        assert.deepEqual(streamingCalls[0].opts.env, { SMART_F5_TEST: "hello" });

        // Java with package and buildOutputDir
        const javaDir = path.join(tmpDir, "src", "com", "example");
        fs.mkdirSync(javaDir, { recursive: true });
        const javaFile = path.join(javaDir, "App.java");
        fs.writeFileSync(javaFile, "package com.example;\npublic class App {}\n");
        mock.state.activeTextEditor = createEditor(javaFile, "java");
        await em.runActiveFile();
        assert.deepEqual(bufferedCalls[1].args, [
            "-g",
            "-d",
            expectedBuildDir,
            javaFile,
            "-Xlint:all"
        ]);
        assert.deepEqual(streamingCalls[1].args, ["-cp", expectedBuildDir, "com.example.App"]);

        // Python with pythonArgs
        const pyFile = path.join(tmpDir, "script.py");
        mock.state.activeTextEditor = createEditor(pyFile, "python");
        await em.runActiveFile();
        assert.deepEqual(streamingCalls[2].args, ["-u", "-B", "-X", "utf8", pyFile]);

        // C++ in Integrated Terminal mode merges env + compiler PATH + buildOutputDir exePath
        mock.state.configs.smartF5.runInTerminal = true;
        mock.state.activeTextEditor = createEditor(cppFile, "cpp");
        await em.runActiveFile();
        assert.equal(mock.state.terminals.length, 1);
        const termEnv = mock.state.terminals[0].options.env;
        assert.equal(termEnv.SMART_F5_TEST, "hello");
        assert.equal(termEnv.Path, `${mockCompilerDir}${path.delimiter}C:\\Windows\\System32`);
        assert.match(mock.state.terminals[0].sentTexts[0].text, /build[\\/]main/);

        tr.dispose();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("ProcessManager: merges custom runtime env without dropping existing environment variables", async () => {
    const pm = new ProcessManager();
    const res = await pm.runBuffered(
        process.execPath,
        ["-e", "console.log(process.env.SMART_F5_CUSTOM_VAR + '|' + Boolean(process.env.PATH || process.env.Path))"],
        { env: { SMART_F5_CUSTOM_VAR: "ok_val" } }
    );
    assert.equal(res.code, 0);
    assert.equal(res.stdout.trim(), "ok_val|true");
});
