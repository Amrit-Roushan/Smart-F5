const Module = require("module");

/**
 * Installs a lightweight mock for the `vscode` module in Node.js unit tests.
 * Returns a controller object to inspect calls and configure test state.
 */
function installVscodeMock() {
    const state = {
        commands: new Map(),
        outputLines: [],
        outputClearedCount: 0,
        outputShownCount: 0,
        errorMessages: [],
        warningMessages: [],
        infoMessages: [],
        activeTextEditor: null,
        terminals: [],
        terminalCloseListeners: new Set(),
        statusBarItems: [],
        activeEditorListeners: new Set(),
        textDocChangeListeners: new Set(),
        shellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        workspaceFolders: undefined,
        configs: {
            smartF5: { saveBeforeRun: true, runInTerminal: false },
            python: { defaultInterpreterPath: undefined }
        }
    };

    const outputChannel = {
        append(text) {
            state.outputLines.push(text);
        },
        appendLine(text) {
            state.outputLines.push(text + "\n");
        },
        clear() {
            state.outputLines = [];
            state.outputClearedCount += 1;
        },
        show() {
            state.outputShownCount += 1;
        },
        dispose() {}
    };

    const vscodeMock = {
        window: {
            get activeTextEditor() {
                return state.activeTextEditor;
            },
            createOutputChannel() {
                return outputChannel;
            },
            createStatusBarItem(alignment, priority) {
                const item = {
                    alignment,
                    priority,
                    text: "",
                    tooltip: "",
                    command: undefined,
                    visible: false,
                    disposed: false,
                    show() {
                        this.visible = true;
                    },
                    hide() {
                        this.visible = false;
                    },
                    dispose() {
                        this.disposed = true;
                        this.visible = false;
                    }
                };
                state.statusBarItems.push(item);
                return item;
            },
            onDidChangeActiveTextEditor(listener) {
                state.activeEditorListeners.add(listener);
                return {
                    dispose() {
                        state.activeEditorListeners.delete(listener);
                    }
                };
            },
            createTerminal(options) {
                const term = {
                    options,
                    shownArgs: [],
                    sentTexts: [],
                    disposed: false,
                    exitStatus: undefined,
                    show(preserveFocus) {
                        this.shownArgs.push(preserveFocus);
                    },
                    sendText(text, addNewLine) {
                        this.sentTexts.push({ text, addNewLine });
                    },
                    dispose() {
                        if (!this.disposed) {
                            this.disposed = true;
                            for (const listener of [...state.terminalCloseListeners]) {
                                listener(this);
                            }
                        }
                    }
                };
                state.terminals.push(term);
                return term;
            },
            onDidCloseTerminal(listener) {
                state.terminalCloseListeners.add(listener);
                return {
                    dispose() {
                        state.terminalCloseListeners.delete(listener);
                    }
                };
            },
            showErrorMessage(msg) {
                state.errorMessages.push(msg);
                return Promise.resolve(undefined);
            },
            showWarningMessage(msg) {
                state.warningMessages.push(msg);
                return Promise.resolve(undefined);
            },
            showInformationMessage(msg) {
                state.infoMessages.push(msg);
                return Promise.resolve(undefined);
            }
        },
        commands: {
            registerCommand(name, handler) {
                state.commands.set(name, handler);
                return { dispose() { state.commands.delete(name); } };
            }
        },
        StatusBarAlignment: { Left: 1, Right: 2 },
        env: {
            get shell() {
                return state.shellPath;
            }
        },
        workspace: {
            get workspaceFolders() {
                return state.workspaceFolders;
            },
            getWorkspaceFolder() {
                if (Array.isArray(state.workspaceFolders) && state.workspaceFolders.length > 0) {
                    return state.workspaceFolders[0];
                }
                return undefined;
            },
            onDidChangeTextDocument(listener) {
                state.textDocChangeListeners.add(listener);
                return {
                    dispose() {
                        state.textDocChangeListeners.delete(listener);
                    }
                };
            },
            getConfiguration(section) {
                const sectionCfg = state.configs[section] || {};
                return {
                    get(key, defaultValue) {
                        return key in sectionCfg && sectionCfg[key] !== undefined
                            ? sectionCfg[key]
                            : defaultValue;
                    }
                };
            }
        }
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
        if (request === "vscode") {
            return vscodeMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    return {
        state,
        outputChannel,
        reset() {
            state.outputLines = [];
            state.outputClearedCount = 0;
            state.outputShownCount = 0;
            state.errorMessages = [];
            state.warningMessages = [];
            state.infoMessages = [];
            state.activeTextEditor = null;
            state.terminals = [];
            state.terminalCloseListeners.clear();
            state.statusBarItems = [];
            state.activeEditorListeners.clear();
            state.textDocChangeListeners.clear();
            state.shellPath = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
            state.workspaceFolders = undefined;
            state.configs.smartF5 = { saveBeforeRun: true, runInTerminal: false };
            state.configs.python = { defaultInterpreterPath: undefined };
        },
        restore() {
            Module._load = originalLoad;
        }
    };
}

module.exports = { installVscodeMock };
