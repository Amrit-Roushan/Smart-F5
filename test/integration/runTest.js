const fs = require("fs");
const os = require("os");
const path = require("path");
const { runTests } = require("@vscode/test-electron");

/**
 * Launches VS Code Extension Host integration tests.
 * Note: First run downloads a local VS Code test binary into `.vscode-test/`
 * (requires internet access unless already cached).
 */
async function main() {
    // Ensure Electron/VS Code launches as GUI Extension Host even if run from a Node/Electron host
    delete process.env.ELECTRON_RUN_AS_NODE;

    const extensionDevelopmentPath = path.resolve(__dirname, "../..");
    const extensionTestsPath = path.resolve(__dirname, "suite/index.js");
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-int-"));
    const workspaceDir = path.join(tempRoot, "workspace");
    const userDataDir = path.join(tempRoot, "user-data");
    const logFile = path.join(tempRoot, "integration.log");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    try {
        await runTests({
            extensionDevelopmentPath,
            extensionTestsPath,
            extensionTestsEnv: {
                SMART_F5_INT_LOG: logFile
            },
            launchArgs: [
                workspaceDir,
                "--disable-extensions",
                `--user-data-dir=${userDataDir}`
            ]
        });
    } finally {
        if (fs.existsSync(logFile)) {
            process.stdout.write(fs.readFileSync(logFile, "utf8"));
        }
        try {
            fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
            // Best-effort cleanup if Windows Electron helper holds a brief lock
        }
    }
}

main().catch((err) => {
    console.error("Integration test run failed:", err);
    process.exit(1);
});
