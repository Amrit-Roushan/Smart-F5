const test = require("node:test");
const assert = require("node:assert/strict");
const { ProcessManager, formatProcessError } = require("../../src/core/processManager");

test("ProcessManager: formatProcessError produces clear messages", () => {
    assert.match(
        formatProcessError({ code: "ENOENT", message: "spawn foo ENOENT" }, "foo"),
        /Executable not found \("foo"\)/
    );
    assert.match(
        formatProcessError({ code: "EACCES", message: "permission denied" }, "foo"),
        /Permission denied/
    );
});

test("ProcessManager: runBuffered captures stdout, stderr, and exit code", async () => {
    const pm = new ProcessManager();
    const res = await pm.runBuffered(process.execPath, [
        "-e",
        "console.log('out'); console.error('err'); process.exit(3);"
    ]);

    assert.equal(res.code, 3);
    assert.equal(res.stopped, false);
    assert.match(res.stdout, /out/);
    assert.match(res.stderr, /err/);
    assert.equal(pm.hasActiveProcess(), false);
});

test("ProcessManager: runBuffered handles ENOENT cleanly", async () => {
    const pm = new ProcessManager();
    const res = await pm.runBuffered("nonexistent_smart_f5_binary_xyz", []);

    assert.equal(res.code, 1);
    assert.match(res.stderr, /Executable not found/);
    assert.equal(pm.hasActiveProcess(), false);
});

test("ProcessManager: stopActiveProcess awaits cleanup and suppresses stale close output deterministically", { timeout: 2000 }, async () => {
    const { EventEmitter } = require("node:events");
    let fakeProc = null;
    let terminateResolve = null;
    const terminateDeferred = new Promise((res) => {
        terminateResolve = res;
    });

    const pm = new ProcessManager({
        spawn: () => {
            fakeProc = new EventEmitter();
            fakeProc.stdout = new EventEmitter();
            fakeProc.stderr = new EventEmitter();
            fakeProc.pid = 4242;
            fakeProc.exitCode = null;
            fakeProc.signalCode = null;
            return fakeProc;
        },
        terminateTree: async (proc) => {
            await terminateDeferred;
            proc.signalCode = "SIGTERM";
            proc.emit("close", null, "SIGTERM");
        }
    });

    const sessionId = pm.beginSession();
    let closeCalled = false;
    const runPromise = pm.runStreaming("node", ["-e", "noop"], {
        sessionId,
        onClose: () => {
            closeCalled = true;
        }
    });

    assert.equal(pm.hasActiveProcess(), true);

    let stopResolved = false;
    const stopPromise = pm.stopActiveProcess().then((stopped) => {
        stopResolved = true;
        return stopped;
    });

    await Promise.resolve();
    assert.equal(stopResolved, false);
    assert.equal(pm.hasActiveProcess(), false);

    terminateResolve();
    const stopped = await stopPromise;
    assert.equal(stopped, true);
    assert.equal(stopResolved, true);

    const result = await runPromise;
    assert.equal(result.stopped, true);
    assert.equal(closeCalled, false);
});

test("ProcessManager: real Windows process-tree termination (bounded)", { timeout: 5000 }, async (t) => {
    if (process.platform !== "win32") {
        t.skip("Windows-only real process-tree check");
        return;
    }

    const pm = new ProcessManager();
    const sessionId = pm.beginSession();
    let stage = "spawn";
    let closeCalled = false;
    let runPromise = null;

    try {
        runPromise = pm.runStreaming(
            process.execPath,
            ["-e", "process.stdout.write('READY\\n'); setInterval(() => {}, 1000);"],
            {
                sessionId,
                onClose: () => {
                    closeCalled = true;
                }
            }
        );

        stage = "wait-active";
        // Wait a short tick for child process to be tracked
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(pm.hasActiveProcess(), true, `Expected active process at stage: ${stage}`);

        stage = "stop-active-process";
        const stopped = await pm.stopActiveProcess();
        assert.equal(stopped, true, `Expected stopActiveProcess() to return true at stage: ${stage}`);
        assert.equal(pm.hasActiveProcess(), false, `Expected no active process after stop at stage: ${stage}`);

        stage = "await-run-promise";
        const result = await Promise.race([
            runPromise,
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`Real process stop timed out at stage: ${stage}`)), 3000)
            )
        ]);
        assert.equal(result.stopped, true);
        assert.equal(closeCalled, false);
    } finally {
        stage = "finally-cleanup";
        await pm.stopActiveProcess().catch(() => {});
        if (runPromise) {
            await Promise.race([runPromise, new Promise((r) => setTimeout(r, 500))]);
        }
    }
});

test("ProcessManager: stale session output and close events do not leak into new session", async () => {
    const pm = new ProcessManager();
    const session1 = pm.beginSession();
    const session1Logs = [];

    const p1 = pm.runStreaming(
        process.execPath,
        ["-e", "setTimeout(() => { console.log('stale'); }, 150);"],
        {
            sessionId: session1,
            onStdout: (t) => session1Logs.push(t),
            onClose: (code) => session1Logs.push(`close:${code}`)
        }
    );

    // Start session 2 before session 1 finishes
    const session2 = pm.beginSession();
    assert.equal(pm.isCurrentSession(session1), false);
    assert.equal(pm.isCurrentSession(session2), true);

    await p1;
    assert.deepEqual(session1Logs, []);
});

test("terminateProcessTree: Windows awaits taskkill and actual exit even when proc.killed is true", async () => {
    const { EventEmitter } = require("node:events");
    const { terminateProcessTree } = require("../../src/core/processManager");

    const proc = new EventEmitter();
    proc.pid = 4321;
    proc.killed = true; // Must NOT be treated as exited
    proc.exitCode = null;
    proc.signalCode = null;
    proc.kill = () => {};

    let taskkillCb = null;
    let resolved = false;
    const termPromise = terminateProcessTree(proc, {
        platform: "win32",
        exitTimeoutMs: 500,
        execFile: (_cmd, _args, _opts, cb) => {
            taskkillCb = cb;
        }
    }).then(() => {
        resolved = true;
    });

    await Promise.resolve();
    assert.equal(resolved, false);

    taskkillCb(null);
    await Promise.resolve();
    // Still waiting for actual proc exit
    assert.equal(resolved, false);

    proc.exitCode = 1;
    proc.emit("exit", 1, null);
    await termPromise;
    assert.equal(resolved, true);
});

test("terminateProcessTree: Windows fallback signals direct child and awaits exit on taskkill failure", async () => {
    const { EventEmitter } = require("node:events");
    const { terminateProcessTree } = require("../../src/core/processManager");

    const proc = new EventEmitter();
    proc.pid = 5678;
    proc.killed = false;
    proc.exitCode = null;
    proc.signalCode = null;

    let directKillCalled = false;
    proc.kill = () => {
        directKillCalled = true;
    };

    let resolved = false;
    const termPromise = terminateProcessTree(proc, {
        platform: "win32",
        exitTimeoutMs: 500,
        execFile: (_cmd, _args, _opts, cb) => {
            cb(new Error("taskkill failed"));
        }
    }).then(() => {
        resolved = true;
    });

    await Promise.resolve();
    assert.equal(directKillCalled, true);
    assert.equal(resolved, false);

    proc.exitCode = 1;
    proc.emit("close", 1, null);
    await termPromise;
    assert.equal(resolved, true);
});

test("terminateProcessTree: POSIX signals process group, escalates to SIGKILL after grace, and awaits exit", async () => {
    const { EventEmitter } = require("node:events");
    const { terminateProcessTree } = require("../../src/core/processManager");

    const proc = new EventEmitter();
    proc.pid = 9876;
    proc.killed = false;
    proc.exitCode = null;
    proc.signalCode = null;
    proc.kill = () => {};

    const signals = [];
    const termPromise = terminateProcessTree(proc, {
        platform: "linux",
        graceMs: 15,
        exitTimeoutMs: 200,
        killProcess: (targetPid, sig) => {
            signals.push([targetPid, sig]);
            if (sig === "SIGKILL") {
                proc.signalCode = "SIGKILL";
                proc.emit("exit", null, "SIGKILL");
            }
            return true;
        }
    });

    await termPromise;
    assert.deepEqual(signals, [
        [-9876, "SIGTERM"],
        [-9876, "SIGKILL"]
    ]);
});

test("terminateProcessTree: returns immediately for already-exited process", async () => {
    const { EventEmitter } = require("node:events");
    const { terminateProcessTree } = require("../../src/core/processManager");

    const proc = new EventEmitter();
    proc.pid = 1111;
    proc.exitCode = 0;
    proc.signalCode = null;

    let called = false;
    await terminateProcessTree(proc, {
        platform: "win32",
        execFile: () => {
            called = true;
        }
    });
    assert.equal(called, false);
});

test("hasProcessExited & terminateProcessTree: treats exitCode: null with omitted signalCode as active and awaits exit without leaking listeners", async () => {
    const { EventEmitter } = require("node:events");
    const { hasProcessExited, terminateProcessTree } = require("../../src/core/processManager");

    const proc = new EventEmitter();
    proc.pid = 7777;
    proc.exitCode = null;
    // signalCode intentionally omitted (undefined)
    proc.kill = () => {};

    assert.equal(hasProcessExited(proc), false);

    let resolved = false;
    const termPromise = terminateProcessTree(proc, {
        platform: "win32",
        exitTimeoutMs: 500,
        execFile: (_cmd, _args, _opts, cb) => cb(null)
    }).then(() => {
        resolved = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    assert.equal(resolved, false);
    assert.equal(proc.listenerCount("exit"), 1);
    assert.equal(proc.listenerCount("close"), 1);
    assert.equal(proc.listenerCount("error"), 1);

    proc.exitCode = 0;
    proc.emit("exit", 0, null);
    await termPromise;

    assert.equal(resolved, true);
    assert.equal(hasProcessExited(proc), true);
    assert.equal(proc.listenerCount("exit"), 0);
    assert.equal(proc.listenerCount("close"), 0);
    assert.equal(proc.listenerCount("error"), 0);
});

test("ProcessManager: real POSIX process-tree termination (bounded)", { timeout: 5000 }, async (t) => {
    if (process.platform === "win32") {
        t.skip("POSIX-only real process-group check");
        return;
    }

    const pm = new ProcessManager();
    const sessionId = pm.beginSession();
    let stage = "spawn";
    let closeCalled = false;
    let runPromise = null;

    try {
        runPromise = pm.runStreaming(
            process.execPath,
            ["-e", "process.stdout.write('READY\\n'); setInterval(() => {}, 1000);"],
            {
                sessionId,
                onClose: () => {
                    closeCalled = true;
                }
            }
        );

        stage = "wait-active";
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(pm.hasActiveProcess(), true, `Expected active process at stage: ${stage}`);

        stage = "stop-active-process";
        const stopped = await pm.stopActiveProcess();
        assert.equal(stopped, true, `Expected stopActiveProcess() to return true at stage: ${stage}`);
        assert.equal(pm.hasActiveProcess(), false, `Expected no active process after stop at stage: ${stage}`);

        stage = "await-run-promise";
        const result = await Promise.race([
            runPromise,
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`Real POSIX process stop timed out at stage: ${stage}`)), 3000)
            )
        ]);
        assert.equal(result.stopped, true);
        assert.equal(closeCalled, false);
    } finally {
        await pm.stopActiveProcess().catch(() => {});
        if (runPromise) {
            await Promise.race([runPromise, new Promise((r) => setTimeout(r, 500))]);
        }
    }
});
