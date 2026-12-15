const vscode = require("vscode");
const { ProcessManager } = require("./src/core/processManager");
const { ExecutionManager } = require("./src/core/executionManager");
const { ToolDetector } = require("./src/detection/toolDetector");
const { TerminalRunner } = require("./src/terminal/terminalRunner");
const { ConfigManager } = require("./src/config/configManager");
const { RunStatusBar } = require("./src/ui/statusBar");

/** @type {ExecutionManager | null} */
let executionManager = null;
/** @type {TerminalRunner | null} */
let terminalRunner = null;
/** @type {RunStatusBar | null} */
let runStatusBar = null;

/**
 * Activates the Smart F5 extension.
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    const outputChannel = vscode.window.createOutputChannel("Smart F5");
    context.subscriptions.push(outputChannel);

    const processManager = new ProcessManager();
    const toolDetector = new ToolDetector({
        getConfiguredPythonPath: () =>
            vscode.workspace.getConfiguration("python").get("defaultInterpreterPath")
    });
    terminalRunner = new TerminalRunner();
    context.subscriptions.push(terminalRunner);

    const configManager = new ConfigManager();

    executionManager = new ExecutionManager({
        outputChannel,
        processManager,
        toolDetector,
        terminalRunner,
        configManager
    });

    context.subscriptions.push(
        vscode.commands.registerCommand("smart-f5.run", async () => {
            if (executionManager) {
                await executionManager.runActiveFile();
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand("smart-f5.stop", async () => {
            if (executionManager) {
                await executionManager.stop();
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand("smart-f5.detectTools", async () => {
            if (executionManager) {
                await executionManager.detectTools();
            }
        })
    );

    runStatusBar = new RunStatusBar();
    context.subscriptions.push(runStatusBar);

    return {
        statusBar: runStatusBar
    };
}

/**
 * Deactivates the Smart F5 extension.
 * Returns a Promise so VS Code waits for child-process tree cleanup.
 * @returns {Promise<void>}
 */
async function deactivate() {
    if (executionManager) {
        const manager = executionManager;
        executionManager = null;
        await manager.stop({ silent: true });
    }
    if (terminalRunner) {
        terminalRunner.dispose();
        terminalRunner = null;
    }
    if (runStatusBar) {
        runStatusBar.dispose();
        runStatusBar = null;
    }
}

module.exports = {
    activate,
    deactivate
};
