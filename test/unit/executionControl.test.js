const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const extension = require("../../extension");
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

function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

test("Phase 1.1: Stop during C++ compiler detection prevents compilation and execution", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    const detectDeferred = createDeferred();
    detector.findWorkingCppCompiler = () => detectDeferred.promise;

    let spawnCalled = false;
    pm.runBuffered = async () => {
        spawnCalled = true;
        return { code: 0, stdout: "", stderr: "", stopped: false };
    };

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\main.cpp", "cpp");

    const runPromise = em.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));

    const stopped = await em.stop();
    assert.equal(stopped, true);

    detectDeferred.resolve("C:\\msys64\\ucrt64\\bin\\g++.exe");
    await runPromise;

    assert.equal(spawnCalled, false);
    assert.equal(mock.state.errorMessages.length, 0);
});

test("Phase 1.1: Stop during Python detection prevents interpreter launch", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    const detectDeferred = createDeferred();
    detector.findWorkingPython = () => detectDeferred.promise;

    let spawnCalled = false;
    pm.runStreaming = async () => {
        spawnCalled = true;
        return { code: 0, stopped: false };
    };

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\app.py", "python");

    const runPromise = em.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));

    const stopped = await em.stop();
    assert.equal(stopped, true);

    detectDeferred.resolve("C:\\Python312\\python.exe");
    await runPromise;

    assert.equal(spawnCalled, false);
    assert.equal(mock.state.errorMessages.length, 0);
});

test("Phase 1.1: Stop during Java JDK detection prevents javac and java launch", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    const detectDeferred = createDeferred();
    detector.findWorkingJavaJdk = () => detectDeferred.promise;

    let compileCalled = false;
    pm.runBuffered = async () => {
        compileCalled = true;
        return { code: 0, stdout: "", stderr: "", stopped: false };
    };

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\Main.java", "java");

    const runPromise = em.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));

    const stopped = await em.stop();
    assert.equal(stopped, true);

    detectDeferred.resolve({ folder: "jdk-21", javac: "javac.exe", java: "java.exe" });
    await runPromise;

    assert.equal(compileCalled, false);
    assert.equal(mock.state.errorMessages.length, 0);
});

test("Phase 1.1: Stop during compilation cancels build and prevents program launch", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingCppCompiler = async () => "C:\\msys64\\ucrt64\\bin\\g++.exe";

    const compileDeferred = createDeferred();
    let runCalled = false;

    pm.runBuffered = async () => compileDeferred.promise;
    pm.stopActiveProcess = async () => {
        compileDeferred.resolve({ code: 1, stdout: "", stderr: "", stopped: true });
        return true;
    };
    pm.runStreaming = async () => {
        runCalled = true;
        return { code: 0, stopped: false };
    };

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\main.cpp", "cpp");

    const runPromise = em.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));

    const stopped = await em.stop();
    assert.equal(stopped, true);
    await runPromise;

    assert.equal(runCalled, false);
    assert.match(mock.state.outputLines.join(""), /\[Smart F5\] Process stopped\./);
});

test("Phase 1.1: Stop during program execution terminates active process", async () => {
    mock.reset();
    const pm = new ProcessManager();
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    // Pass node -e "setInterval(()=>{}, 1000)" via a fake .py file where python is node.exe,
    // or spawn directly via runStreaming: here we test ExecutionManager.stop() on a real spawned process
    const fakeProc = new EventEmitter();
    fakeProc.stdout = new EventEmitter();
    fakeProc.stderr = new EventEmitter();
    fakeProc.pid = 999999;
    fakeProc.killed = false;
    fakeProc.exitCode = null;
    fakeProc.signalCode = null;

    let terminated = false;
    const realPm = new ProcessManager({
        spawn: () => fakeProc,
        terminateTree: async () => {
            terminated = true;
            fakeProc.killed = true;
            fakeProc.emit("close", null, "SIGTERM");
        }
    });

    const em2 = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: realPm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\loop.py", "python");

    const runPromise = em2.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(realPm.hasActiveProcess(), true);

    const stopped = await em2.stop();
    await runPromise;

    assert.equal(stopped, true);
    assert.equal(terminated, true);
    assert.equal(realPm.hasActiveProcess(), false);
    assert.match(mock.state.outputLines.join(""), /\[Smart F5\] Process stopped\./);
});

test("Phase 1.1: Pressing F5 while another program is running terminates old and starts new", async () => {
    mock.reset();
    const events = [];
    let spawnCount = 0;
    const procs = [];

    const pm = new ProcessManager({
        spawn: () => {
            spawnCount += 1;
            const id = spawnCount;
            events.push(`spawn:${id}`);
            const proc = new EventEmitter();
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.pid = 1000 + id;
            proc.killed = false;
            proc.exitCode = null;
            proc.signalCode = null;
            procs.push(proc);
            return proc;
        },
        terminateTree: async (proc) => {
            events.push(`kill:${proc.pid}`);
            proc.killed = true;
            proc.emit("close", null, "SIGTERM");
        }
    });

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\first.py", "python");

    const run1 = em.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(spawnCount, 1);

    // Second F5 while first is still running
    mock.state.activeTextEditor = createEditor("C:\\temp\\second.py", "python");
    const run2 = em.runActiveFile();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(spawnCount, 2);
    assert.deepEqual(events, ["spawn:1", "kill:1001", "spawn:2"]);

    // Old process emits late stdout and close AFTER new run started
    procs[0].stdout.emit("data", Buffer.from("STALE_OUTPUT_FROM_RUN_1\n"));
    procs[0].emit("close", 0, null);

    // New process emits its output and exits cleanly
    procs[1].stdout.emit("data", Buffer.from("FRESH_OUTPUT_FROM_RUN_2\n"));
    procs[1].emit("close", 0, null);

    await Promise.all([run1, run2]);

    const output = mock.state.outputLines.join("");
    assert.doesNotMatch(output, /STALE_OUTPUT_FROM_RUN_1/);
    assert.match(output, /FRESH_OUTPUT_FROM_RUN_2/);
    assert.match(output, /Process exited with code 0\./);
});

test("Deterministic: replacement run does not spawn until previous process termination completes", async () => {
    mock.reset();
    const events = [];
    const terminateDeferred = createDeferred();
    const procs = [];

    const pm = new ProcessManager({
        spawn: (cmd) => {
            events.push(`spawn:${procs.length + 1}`);
            const proc = new EventEmitter();
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.pid = 2000 + procs.length + 1;
            proc.exitCode = null;
            proc.signalCode = null;
            procs.push(proc);
            return proc;
        },
        terminateTree: async (proc) => {
            events.push(`terminate-start:${proc.pid}`);
            await terminateDeferred.promise;
            events.push(`terminate-done:${proc.pid}`);
            proc.exitCode = 1;
            proc.emit("close", 1, null);
        }
    });

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\one.py", "python");

    const run1 = em.runActiveFile();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(events, ["spawn:1"]);

    // Trigger replacement F5 while run 1 is active
    mock.state.activeTextEditor = createEditor("C:\\temp\\two.py", "python");
    const run2 = em.runActiveFile();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Must be waiting on terminateDeferred, NOT spawned yet
    assert.deepEqual(events, ["spawn:1", "terminate-start:2001"]);
    assert.equal(procs.length, 1);

    terminateDeferred.resolve();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.deepEqual(events, ["spawn:1", "terminate-start:2001", "terminate-done:2001", "spawn:2"]);
    procs[1].exitCode = 0;
    procs[1].emit("close", 0, null);
    await Promise.all([run1, run2]);
});

test("Deterministic: Stop during deferred file save prevents compilation or execution", async () => {
    mock.reset();
    const saveDeferred = createDeferred();
    let spawnCalled = false;

    const pm = new ProcessManager({
        spawn: () => {
            spawnCalled = true;
            return new EventEmitter();
        }
    });
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = {
        document: {
            isUntitled: false,
            isDirty: true,
            fileName: "C:\\temp\\unsaved.py",
            languageId: "python",
            uri: { scheme: "file" },
            save: () => saveDeferred.promise
        }
    };

    const runPromise = em.runActiveFile();
    await new Promise((r) => setImmediate(r));

    const stopped = await em.stop();
    assert.equal(stopped, true);

    saveDeferred.resolve(true);
    await runPromise;

    assert.equal(spawnCalled, false);
});

test("Deterministic: rapid consecutive F5 requests queued during save/detection launch only the newest", async () => {
    mock.reset();
    const saveDeferred = createDeferred();
    const spawnedArgs = [];

    const pm = new ProcessManager({
        spawn: (_cmd, args) => {
            spawnedArgs.push(args);
            const proc = new EventEmitter();
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.pid = 3000 + spawnedArgs.length;
            proc.exitCode = null;
            proc.signalCode = null;
            setImmediate(() => {
                proc.exitCode = 0;
                proc.emit("close", 0, null);
            });
            return proc;
        }
    });
    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });

    const makeEditor = (filePath) => ({
        document: {
            isUntitled: false,
            isDirty: true,
            fileName: filePath,
            languageId: "python",
            uri: { scheme: "file" },
            save: () => saveDeferred.promise
        }
    });

    mock.state.activeTextEditor = makeEditor("C:\\temp\\first.py");
    const r1 = em.runActiveFile();
    mock.state.activeTextEditor = makeEditor("C:\\temp\\second.py");
    const r2 = em.runActiveFile();
    mock.state.activeTextEditor = makeEditor("C:\\temp\\third.py");
    const r3 = em.runActiveFile();

    saveDeferred.resolve(true);
    await Promise.all([r1, r2, r3]);

    assert.equal(spawnedArgs.length, 1);
    assert.deepEqual(spawnedArgs[0], ["-u", "C:\\temp\\third.py"]);
});

test("Deterministic: transition queue accepts later request after a transition rejects", async () => {
    mock.reset();
    let stopAttempts = 0;
    let spawnCount = 0;

    const pm = new ProcessManager({
        spawn: () => {
            spawnCount += 1;
            const proc = new EventEmitter();
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.pid = 4000;
            proc.exitCode = null;
            proc.signalCode = null;
            setImmediate(() => {
                proc.exitCode = 0;
                proc.emit("close", 0, null);
            });
            return proc;
        }
    });
    pm.stopActiveProcess = async () => {
        stopAttempts += 1;
        if (stopAttempts === 1) {
            throw new Error("simulated transition failure");
        }
        return false;
    };

    const detector = new ToolDetector({ isExecutableWorking: async () => false });
    detector.findWorkingPython = async () => process.execPath;

    const em = new ExecutionManager({ outputChannel: mock.outputChannel, processManager: pm, toolDetector: detector });
    mock.state.activeTextEditor = createEditor("C:\\temp\\recover.py", "python");

    await assert.rejects(() => em.runActiveFile(), /simulated transition failure/);
    await em.runActiveFile();

    assert.equal(stopAttempts, 2);
    assert.equal(spawnCount, 1);
});

test("Phase 1.1: Extension deactivation waits for active process cleanup deterministically", async () => {
    mock.reset();
    const origStopActiveProcess = ProcessManager.prototype.stopActiveProcess;
    const cleanupDeferred = createDeferred();
    let stopInvoked = false;
    let deactivateResolved = false;

    // Simulate an active process being cleaned up during deactivate()
    ProcessManager.prototype.stopActiveProcess = async function patchedStop() {
        stopInvoked = true;
        await cleanupDeferred.promise;
        return true;
    };

    try {
        const context = { subscriptions: [] };
        extension.activate(context);

        const deactPromise = extension.deactivate().then(() => {
            deactivateResolved = true;
        });

        await new Promise((r) => setImmediate(r));
        assert.equal(stopInvoked, true);
        assert.equal(deactivateResolved, false);

        cleanupDeferred.resolve();
        await deactPromise;
        assert.equal(deactivateResolved, true);
    } finally {
        ProcessManager.prototype.stopActiveProcess = origStopActiveProcess;
    }
});
