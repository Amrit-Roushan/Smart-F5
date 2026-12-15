const cp = require("child_process");
const { StringDecoder } = require("string_decoder");
const platform = require("../utils/platform");
const { buildTerminalCommand } = require("../utils/shellQuote");

const DEFAULT_POSIX_GRACE_MS = 500;
const DEFAULT_EXIT_TIMEOUT_MS = 2000;

/**
 * Formats a child_process spawn/runtime error into a clear, actionable message.
 * @param {NodeJS.ErrnoException} err
 * @param {string} command
 * @returns {string}
 */
function formatProcessError(err, command) {
    if (!err) return "Unknown process error.";
    if (err.code === "ENOENT") {
        return `Executable not found ("${command}"). Verify the tool is installed and accessible.`;
    }
    if (err.code === "EACCES" || err.code === "EPERM") {
        return `Permission denied when launching "${command}": ${err.message}`;
    }
    return err.message || String(err);
}

/**
 * Returns true only if the child process has actually exited.
 * Does NOT treat `proc.killed` as proof of exit.
 * @param {cp.ChildProcess | null | undefined} proc
 * @returns {boolean}
 */
function hasProcessExited(proc) {
    if (!proc) return true;
    return typeof proc.exitCode === "number" || (proc.signalCode !== null && proc.signalCode !== undefined);
}

/**
 * Waits for a ChildProcess to emit `exit`, `close`, or `error`, bounded by `timeoutMs`.
 * Always cleans up its temporary listeners.
 * @param {cp.ChildProcess} proc
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} true if process exited, false if timed out
 */
function waitForProcessExit(proc, timeoutMs) {
    if (!proc || hasProcessExited(proc)) {
        return Promise.resolve(true);
    }

    return new Promise((resolve) => {
        let settled = false;
        let timer = null;

        const cleanup = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            proc.removeListener("exit", onDone);
            proc.removeListener("close", onDone);
            proc.removeListener("error", onDone);
        };

        const onDone = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(true);
        };

        proc.once("exit", onDone);
        proc.once("close", onDone);
        proc.once("error", onDone);

        timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(hasProcessExited(proc));
        }, timeoutMs);
        if (typeof timer.unref === "function") {
            timer.unref();
        }
    });
}

/**
 * Sends a signal to a POSIX process group, falling back to direct child signaling.
 * @param {cp.ChildProcess} proc
 * @param {number} pid
 * @param {NodeJS.Signals} signal
 * @param {(pid: number, signal?: NodeJS.Signals | number) => boolean} killProcess
 */
function signalPosixGroupOrChild(proc, pid, signal, killProcess) {
    try {
        killProcess(-pid, signal);
    } catch {
        try {
            proc.kill(signal);
        } catch {
            // Ignore if process already exited
        }
    }
}

/**
 * Terminates a process and its descendant tree in a platform-appropriate way,
 * awaiting actual process exit (with bounded timeouts so shutdown cannot hang).
 * @param {cp.ChildProcess} proc
 * @param {string | {
 *   platform?: string,
 *   execFile?: typeof cp.execFile,
 *   killProcess?: typeof process.kill,
 *   graceMs?: number,
 *   exitTimeoutMs?: number
 * }} [optionsOrPlatform]
 * @returns {Promise<void>}
 */
async function terminateProcessTree(proc, optionsOrPlatform) {
    const opts = typeof optionsOrPlatform === "string"
        ? { platform: optionsOrPlatform }
        : (optionsOrPlatform || {});

    const targetPlatform = opts.platform;
    const execFileFn = opts.execFile || cp.execFile;
    const killProcess = opts.killProcess || process.kill.bind(process);
    const graceMs = opts.graceMs ?? DEFAULT_POSIX_GRACE_MS;
    const exitTimeoutMs = opts.exitTimeoutMs ?? DEFAULT_EXIT_TIMEOUT_MS;

    if (!proc || hasProcessExited(proc)) {
        return;
    }

    const pid = proc.pid;
    if (!pid) {
        try {
            proc.kill();
        } catch {
            // Ignore if already exited
        }
        await waitForProcessExit(proc, exitTimeoutMs);
        return;
    }

    if (platform.isWindows(targetPlatform)) {
        const taskkillErr = await new Promise((resolve) => {
            execFileFn(
                "taskkill",
                ["/PID", String(pid), "/T", "/F"],
                { windowsHide: true, timeout: exitTimeoutMs },
                (err) => resolve(err || null)
            );
        });

        if (taskkillErr && !hasProcessExited(proc)) {
            try {
                proc.kill();
            } catch {
                // Ignore if already exited
            }
        }

        await waitForProcessExit(proc, exitTimeoutMs);
        return;
    }

    // POSIX: signal detached process group with SIGTERM, wait grace period, escalate to SIGKILL
    signalPosixGroupOrChild(proc, pid, "SIGTERM", killProcess);
    const exitedGracefully = await waitForProcessExit(proc, graceMs);
    if (!exitedGracefully && !hasProcessExited(proc)) {
        signalPosixGroupOrChild(proc, pid, "SIGKILL", killProcess);
        await waitForProcessExit(proc, exitTimeoutMs);
    }
}

/**
 * Merges custom runtime environment variables into `baseEnv` and prepends `extraPath` to PATH.
 * Handles Windows case-insensitive `Path`/`PATH` keys without dropping existing variables.
 * @param {NodeJS.ProcessEnv} baseEnv
 * @param {Record<string, string>} [customEnv]
 * @param {string} [extraPath]
 * @returns {NodeJS.ProcessEnv}
 */
function mergeExecutionEnv(baseEnv, customEnv, extraPath) {
    const merged = { ...baseEnv };
    if (customEnv) {
        for (const [key, val] of Object.entries(customEnv)) {
            if (key.toLowerCase() === "path") {
                const existingKey =
                    Object.keys(merged).find((k) => k.toLowerCase() === "path") || key;
                merged[existingKey] = val;
            } else {
                merged[key] = val;
            }
        }
    }
    return platform.prependToPath(merged, extraPath || "");
}

function resolveSpawnInvocation(command, args, platformOverride) {
    if (platform.isWindows(platformOverride) && /\.(cmd|bat)$/i.test(command)) {
        const cmdLine = buildTerminalCommand(command, args, { shellKind: "cmd" });
        return {
            file: process.env.ComSpec || "cmd.exe",
            args: ["/d", "/s", "/c", `"${cmdLine}"`],
            extraSpawnOpts: { windowsVerbatimArguments: true, windowsHide: true }
        };
    }
    return {
        file: command,
        args,
        extraSpawnOpts: {}
    };
}

class ProcessManager {
    /**
     * @param {{
     *   spawn?: typeof cp.spawn,
     *   terminateTree?: typeof terminateProcessTree
     * }} [deps]
     */
    constructor(deps = {}) {
        this._spawn = deps.spawn || cp.spawn;
        this._terminateTree = deps.terminateTree || terminateProcessTree;
        this._nextId = 1;
        /** @type {{ id: number, proc: cp.ChildProcess, stopped: boolean, kind: string, sessionId: number } | null} */
        this._active = null;
        /** @type {number} */
        this._currentSessionId = 0;
    }

    /**
     * Starts a new logical execution session, invalidating stale callbacks from older sessions.
     * @returns {number}
     */
    beginSession() {
        this._currentSessionId += 1;
        return this._currentSessionId;
    }

    /**
     * Invalidates the current session without starting a new execution.
     * @returns {number}
     */
    invalidateSession() {
        this._currentSessionId += 1;
        return this._currentSessionId;
    }

    /**
     * Checks whether a session ID is still the active session.
     * @param {number} sessionId
     * @returns {boolean}
     */
    isCurrentSession(sessionId) {
        return sessionId === this._currentSessionId;
    }

    /**
     * Returns true if a tracked compilation or execution process is currently active.
     * @returns {boolean}
     */
    hasActiveProcess() {
        return this._active !== null;
    }

    /**
     * Runs a short-lived process (such as a compiler) and buffers stdout/stderr.
     * Tracked so it can be cancelled via stopActiveProcess().
     * @param {string} command
     * @param {string[]} args
     * @param {{ cwd?: string, extraPath?: string, sessionId?: number }} [options]
     * @returns {Promise<{ code: number, stdout: string, stderr: string, stopped: boolean, error?: NodeJS.ErrnoException }>}
     */
    runBuffered(command, args, options = {}) {
        const { cwd, extraPath, env: customEnv, sessionId = this._currentSessionId } = options;
        if (!this.isCurrentSession(sessionId)) {
            return Promise.resolve({ code: 1, stdout: "", stderr: "", stopped: true });
        }
        return new Promise((resolve) => {
            const env = mergeExecutionEnv(process.env, customEnv, extraPath);
            let invocation;
            try {
                invocation = resolveSpawnInvocation(command, args);
            } catch (err) {
                resolve({
                    code: 1,
                    stdout: "",
                    stderr: err.message || String(err),
                    stopped: false,
                    error: err
                });
                return;
            }
            const spawnOpts = {
                cwd,
                env,
                shell: false,
                detached: !platform.isWindows(),
                ...invocation.extraSpawnOpts
            };

            let proc;
            try {
                proc = this._spawn(invocation.file, invocation.args, spawnOpts);
            } catch (err) {
                resolve({
                    code: 1,
                    stdout: "",
                    stderr: formatProcessError(err, command),
                    stopped: false,
                    error: err
                });
                return;
            }

            const entry = {
                id: this._nextId++,
                proc,
                stopped: false,
                kind: "build",
                sessionId
            };
            this._active = entry;

            const stdoutDecoder = new StringDecoder("utf8");
            const stderrDecoder = new StringDecoder("utf8");
            let stdout = "";
            let stderr = "";
            let settled = false;

            const onStdoutData = (chunk) => {
                stdout += stdoutDecoder.write(chunk);
            };
            const onStderrData = (chunk) => {
                stderr += stderrDecoder.write(chunk);
            };

            const cleanupListeners = () => {
                if (proc.stdout) proc.stdout.removeListener("data", onStdoutData);
                if (proc.stderr) proc.stderr.removeListener("data", onStderrData);
                proc.removeListener("error", onProcError);
                proc.removeListener("close", onProcClose);
            };

            const finalize = (result) => {
                if (settled) return;
                settled = true;
                cleanupListeners();
                if (this._active && this._active.id === entry.id) {
                    this._active = null;
                }
                resolve(result);
            };

            const onProcError = (err) => {
                stdout += stdoutDecoder.end();
                stderr += stderrDecoder.end();
                const errMsg = formatProcessError(err, command);
                finalize({
                    code: 1,
                    stdout,
                    stderr: stderr ? `${stderr}\n${errMsg}` : errMsg,
                    stopped: entry.stopped,
                    error: err
                });
            };

            const onProcClose = (code, signal) => {
                stdout += stdoutDecoder.end();
                stderr += stderrDecoder.end();
                finalize({
                    code: entry.stopped ? 1 : (code ?? (signal ? 1 : 0)),
                    stdout,
                    stderr,
                    stopped: entry.stopped
                });
            };

            if (proc.stdout) proc.stdout.on("data", onStdoutData);
            if (proc.stderr) proc.stderr.on("data", onStderrData);
            proc.on("error", onProcError);
            proc.on("close", onProcClose);
        });
    }

    /**
     * Runs a process and streams stdout/stderr in real time.
     * Prevents stale output from stopped or superseded sessions.
     * @param {string} command
     * @param {string[]} args
     * @param {{
     *   cwd?: string,
     *   extraPath?: string,
     *   sessionId?: number,
     *   onStdout?: (text: string) => void,
     *   onStderr?: (text: string) => void,
     *   onError?: (message: string, err: NodeJS.ErrnoException) => void,
     *   onClose?: (code: number, signal: NodeJS.Signals | null) => void
     * }} [options]
     * @returns {Promise<{ code: number, stopped: boolean, error?: NodeJS.ErrnoException }>}
     */
    runStreaming(command, args, options = {}) {
        const {
            cwd,
            extraPath,
            env: customEnv,
            sessionId = this._currentSessionId,
            onStdout,
            onStderr,
            onError,
            onClose
        } = options;

        return new Promise((resolve) => {
            if (!this.isCurrentSession(sessionId)) {
                resolve({ code: 1, stopped: true });
                return;
            }
            const env = mergeExecutionEnv(process.env, customEnv, extraPath);
            let invocation;
            try {
                invocation = resolveSpawnInvocation(command, args);
            } catch (err) {
                const msg = err.message || String(err);
                if (this.isCurrentSession(sessionId) && onError) {
                    onError(msg, err);
                }
                resolve({ code: 1, stopped: false, error: err });
                return;
            }
            const spawnOpts = {
                cwd,
                env,
                shell: false,
                detached: !platform.isWindows(),
                ...invocation.extraSpawnOpts
            };

            let proc;
            try {
                proc = this._spawn(invocation.file, invocation.args, spawnOpts);
            } catch (err) {
                const msg = formatProcessError(err, command);
                if (this.isCurrentSession(sessionId) && onError) {
                    onError(msg, err);
                }
                resolve({ code: 1, stopped: false, error: err });
                return;
            }

            const entry = {
                id: this._nextId++,
                proc,
                stopped: false,
                kind: "run",
                sessionId
            };
            this._active = entry;

            const stdoutDecoder = new StringDecoder("utf8");
            const stderrDecoder = new StringDecoder("utf8");
            let settled = false;

            const isLive = () => !entry.stopped && this.isCurrentSession(sessionId);

            const onStdoutData = (chunk) => {
                const text = stdoutDecoder.write(chunk);
                if (text && isLive() && onStdout) {
                    onStdout(text);
                }
            };

            const onStderrData = (chunk) => {
                const text = stderrDecoder.write(chunk);
                if (text && isLive() && onStderr) {
                    onStderr(text);
                }
            };

            const cleanupListeners = () => {
                if (proc.stdout) proc.stdout.removeListener("data", onStdoutData);
                if (proc.stderr) proc.stderr.removeListener("data", onStderrData);
                proc.removeListener("error", onProcError);
                proc.removeListener("close", onProcClose);
            };

            const finalize = (result) => {
                if (settled) return;
                settled = true;
                cleanupListeners();
                if (this._active && this._active.id === entry.id) {
                    this._active = null;
                }
                resolve(result);
            };

            const onProcError = (err) => {
                const tailOut = stdoutDecoder.end();
                const tailErr = stderrDecoder.end();
                if (tailOut && isLive() && onStdout) onStdout(tailOut);
                if (tailErr && isLive() && onStderr) onStderr(tailErr);

                const msg = formatProcessError(err, command);
                if (isLive() && onError) {
                    onError(msg, err);
                }
                finalize({ code: 1, stopped: entry.stopped, error: err });
            };

            const onProcClose = (code, signal) => {
                const tailOut = stdoutDecoder.end();
                const tailErr = stderrDecoder.end();
                if (tailOut && isLive() && onStdout) onStdout(tailOut);
                if (tailErr && isLive() && onStderr) onStderr(tailErr);

                const exitCode = code ?? (signal ? 1 : 0);
                if (isLive() && onClose) {
                    onClose(exitCode, signal);
                }
                finalize({ code: exitCode, stopped: entry.stopped });
            };

            if (proc.stdout) proc.stdout.on("data", onStdoutData);
            if (proc.stderr) proc.stderr.on("data", onStderrData);
            proc.on("error", onProcError);
            proc.on("close", onProcClose);
        });
    }

    /**
     * Stops the currently active process (build or run) and awaits its tree termination.
     * @returns {Promise<boolean>} true if an active process was stopped.
     */
    async stopActiveProcess() {
        const entry = this._active;
        if (!entry) return false;

        entry.stopped = true;
        this._active = null;
        await this._terminateTree(entry.proc);
        return true;
    }
}

module.exports = {
    ProcessManager,
    formatProcessError,
    hasProcessExited,
    waitForProcessExit,
    terminateProcessTree,
    resolveSpawnInvocation
};
