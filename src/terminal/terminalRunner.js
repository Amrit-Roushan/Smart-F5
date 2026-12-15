const vscode = require("vscode");
const platform = require("../utils/platform");
const {
    detectShellKind,
    quoteForShell,
    buildTerminalCommand
} = require("../utils/shellQuote");

class TerminalRunner {
    /**
     * @param {{
     *   createTerminal?: typeof vscode.window.createTerminal,
     *   onDidCloseTerminal?: typeof vscode.window.onDidCloseTerminal,
     *   getShellPath?: () => string | undefined
     * }} [deps]
     */
    constructor(deps = {}) {
        this._createTerminal =
            deps.createTerminal || ((opts) => vscode.window.createTerminal(opts));
        this._onDidCloseTerminal =
            deps.onDidCloseTerminal || ((listener) => vscode.window.onDidCloseTerminal(listener));
        this._getShellPath =
            deps.getShellPath || (() => (vscode.env ? vscode.env.shell : undefined));
        this._getEnv = deps.getEnv || (() => process.env);

        /** @type {vscode.Terminal | null} */
        this._terminal = null;
        /** @type {number | null} */
        this._activeSessionId = null;
        /** @type {((code: number) => void) | null} */
        this._activeOnClose = null;
        /** @type {((sessionId: number) => boolean) | null} */
        this._activeIsCurrentSession = null;

        this._closeSubscription = this._onDidCloseTerminal((closedTerminal) => {
            this._handleTerminalClosed(closedTerminal);
        });
    }

    /**
     * @returns {boolean}
     */
    hasActiveTerminal() {
        return this._terminal !== null;
    }

    /**
     * Launches a command in a dedicated VS Code Integrated Terminal.
     * Disposes any previous Smart F5 terminal first to avoid duplicates.
     * @param {string} command
     * @param {string[]} args
     * @param {{
     *   cwd?: string,
     *   extraPath?: string,
     *   sessionId: number,
     *   isCurrentSession?: (sessionId: number) => boolean,
     *   onClose?: (code: number) => void
     * }} options
     * @returns {{ started: boolean, commandLine?: string }}
     */
    run(command, args, options) {
        const { cwd, extraPath, env: customEnv, sessionId, isCurrentSession, onClose } = options;

        if (isCurrentSession && !isCurrentSession(sessionId)) {
            return { started: false };
        }

        // Ensure no duplicate Smart F5 terminal remains from an earlier run
        this.stop();

        let env = customEnv ? { ...customEnv } : undefined;
        if (extraPath) {
            const baseEnv = this._getEnv();
            const baseForPath = { ...baseEnv };
            if (customEnv) {
                for (const [k, v] of Object.entries(customEnv)) {
                    if (k.toLowerCase() === "path") {
                        const existingKey =
                            Object.keys(baseForPath).find((bk) => bk.toLowerCase() === "path") || k;
                        baseForPath[existingKey] = v;
                    }
                }
            }
            const updated = platform.prependToPath(baseForPath, extraPath);
            const pathKey = Object.keys(updated).find((k) => k.toLowerCase() === "path") || "PATH";
            env = { ...(env || {}), [pathKey]: updated[pathKey] };
        }
        const terminal = this._createTerminal({
            name: "Smart F5",
            cwd,
            env
        });

        this._terminal = terminal;
        this._activeSessionId = sessionId;
        this._activeOnClose = onClose || null;
        this._activeIsCurrentSession = isCurrentSession || null;

        const commandLine = buildTerminalCommand(command, args, {
            shellPath: this._getShellPath()
        });

        // Focus the terminal so the user can immediately type into stdin
        terminal.show(false);
        terminal.sendText(commandLine, true);

        return { started: true, commandLine };
    }

    /**
     * Handles terminal close events while ignoring stale/stopped terminals.
     * @param {vscode.Terminal} closedTerminal
     */
    _handleTerminalClosed(closedTerminal) {
        if (!this._terminal || closedTerminal !== this._terminal) {
            return;
        }

        const sessionId = this._activeSessionId;
        const onClose = this._activeOnClose;
        const isCurrentSession = this._activeIsCurrentSession;

        this._terminal = null;
        this._activeSessionId = null;
        this._activeOnClose = null;
        this._activeIsCurrentSession = null;

        if (
            onClose &&
            sessionId !== null &&
            (!isCurrentSession || isCurrentSession(sessionId))
        ) {
            const exitCode =
                closedTerminal && closedTerminal.exitStatus && typeof closedTerminal.exitStatus.code === "number"
                    ? closedTerminal.exitStatus.code
                    : 0;
            onClose(exitCode);
        }
    }

    /**
     * Stops and disposes the active Smart F5 terminal if one exists.
     * Clears active references before disposing so stale close callbacks are suppressed.
     * @returns {boolean}
     */
    stop() {
        if (!this._terminal) {
            return false;
        }

        const terminal = this._terminal;
        this._terminal = null;
        this._activeSessionId = null;
        this._activeOnClose = null;
        this._activeIsCurrentSession = null;

        try {
            terminal.dispose();
        } catch {
            // Ignore if already disposed
        }
        return true;
    }

    /**
     * Disposes the active terminal and the `onDidCloseTerminal` listener.
     */
    dispose() {
        this.stop();
        if (this._closeSubscription) {
            this._closeSubscription.dispose();
            this._closeSubscription = null;
        }
    }
}

module.exports = {
    TerminalRunner,
    detectShellKind,
    quoteForShell,
    buildTerminalCommand
};
