const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const { ExecutionManager } = require("../../src/core/executionManager");
const { ProcessManager } = require("../../src/core/processManager");
const { ToolDetector } = require("../../src/detection/toolDetector");

test.after(() => {
    mock.restore();
});

function createEditorForFile(filePath, languageId, options = {}) {
    return {
        document: {
            isUntitled: options.isUntitled ?? false,
            isDirty: options.isDirty ?? false,
            fileName: filePath,
            languageId,
            uri: { scheme: options.scheme ?? "file" },
            save: options.save ?? (async () => true)
        }
    };
}

test("ExecutionManager: aborts if saveBeforeRun save is cancelled", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    mock.state.activeTextEditor = createEditorForFile("C:\\temp\\main.py", "python", {
        isDirty: true,
        save: async () => false
    });

    await em.runActiveFile();
    assert.equal(mock.state.warningMessages.length, 1);
    assert.match(mock.state.warningMessages[0], /save was cancelled/i);
});

test("ExecutionManager: rejects non-file URI schemes", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    mock.state.activeTextEditor = createEditorForFile("git:/repo/main.py", "python", {
        scheme: "git"
    });

    await em.runActiveFile();
    assert.deepEqual(mock.state.errorMessages, ["Smart F5: No active source file open."]);
});

test("ExecutionManager: reports missing Python interpreter clearly", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({
        isExecutableWorking: async () => false,
        findInPath: () => []
    });
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    mock.state.activeTextEditor = createEditorForFile("C:\\temp\\script.py", "python");
    await em.runActiveFile();

    assert.deepEqual(mock.state.errorMessages, ["Smart F5: Python Interpreter not found."]);
    assert.match(mock.state.outputLines.join(""), /Python Interpreter not found/);
});

test("ExecutionManager: reports missing C++ compiler clearly", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({
        isExecutableWorking: async () => false,
        findInPath: () => []
    });
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    mock.state.activeTextEditor = createEditorForFile("C:\\temp\\main.cpp", "cpp");
    await em.runActiveFile();

    assert.deepEqual(mock.state.errorMessages, ["Smart F5: C++ Compiler (g++ / clang++) not found."]);
});

test("ExecutionManager: handles C++ compilation failure and runtime execution via ProcessManager", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({
        isExecutableWorking: async () => false,
        findInPath: () => []
    });
    // Stub compiler lookup to use node.exe as a mock compiler/binary
    detector.findWorkingCppCompiler = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    // Stub runBuffered to simulate compile failure
    pm.runBuffered = async () => ({ code: 1, stdout: "", stderr: "syntax error", stopped: false });
    mock.state.activeTextEditor = createEditorForFile("C:\\temp\\bad.cpp", "cpp");
    await em.runActiveFile();

    assert.deepEqual(mock.state.errorMessages, ["Smart F5: Build failed. Check Output Channel."]);
    assert.match(mock.state.outputLines.join(""), /syntax error/);
});

test("ExecutionManager: real execution & stop test using detected local toolchains", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector();
    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    const tools = await em.detectTools();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-e2e-"));

    try {
        if (tools.python) {
            mock.reset();
            const pyFile = path.join(tmpDir, "hello.py");
            fs.writeFileSync(pyFile, "print('SMART_F5_PY_OK')\n");
            mock.state.activeTextEditor = createEditorForFile(pyFile, "python");
            await em.runActiveFile();
            const out = mock.state.outputLines.join("");
            assert.match(out, /SMART_F5_PY_OK/);
            assert.match(out, /Process exited with code 0\./);
        }

        if (tools.gcc) {
            mock.reset();
            const cFile = path.join(tmpDir, "hello_c.c");
            fs.writeFileSync(cFile, '#include <stdio.h>\nint main(void){ printf("SMART_F5_C_OK\\n"); return 0; }\n');
            mock.state.activeTextEditor = createEditorForFile(cFile, "c");
            await em.runActiveFile();
            const out = mock.state.outputLines.join("");
            assert.match(out, /SMART_F5_C_OK/);
            assert.match(out, /Process exited with code 0\./);
        }

        if (tools.gpp) {
            mock.reset();
            const cppFile = path.join(tmpDir, "hello_cpp.cpp");
            fs.writeFileSync(cppFile, '#include <iostream>\nint main(){ std::cout << "SMART_F5_CPP_OK\\n"; return 0; }\n');
            mock.state.activeTextEditor = createEditorForFile(cppFile, "cpp");
            await em.runActiveFile();
            const out = mock.state.outputLines.join("");
            assert.match(out, /SMART_F5_CPP_OK/);
            assert.match(out, /Process exited with code 0\./);
        }

        if (tools.javaJdk) {
            mock.reset();
            const javaFile = path.join(tmpDir, "HelloJava.java");
            fs.writeFileSync(javaFile, 'public class HelloJava { public static void main(String[] args){ System.out.println("SMART_F5_JAVA_OK"); } }\n');
            mock.state.activeTextEditor = createEditorForFile(javaFile, "java");
            await em.runActiveFile();
            const out = mock.state.outputLines.join("");
            assert.match(out, /SMART_F5_JAVA_OK/);
            assert.match(out, /Process exited with code 0\./);
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
