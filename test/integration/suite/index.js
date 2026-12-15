const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

function appendLog(msg) {
    process.stdout.write(msg);
    if (process.env.SMART_F5_INT_LOG) {
        fs.appendFileSync(process.env.SMART_F5_INT_LOG, msg);
    }
}

async function runTest(name, fn, results) {
    const start = Date.now();
    try {
        await fn();
        results.passed += 1;
        appendLog(`✔ ${name} (${Date.now() - start}ms)\n`);
    } catch (err) {
        results.failed += 1;
        appendLog(`✖ ${name} (${Date.now() - start}ms)\n${err && err.stack ? err.stack : err}\n`);
    }
}

async function run() {
    const suiteStart = Date.now();
    const results = { passed: 0, failed: 0, skipped: 0 };

    const workspaceFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    assert.ok(workspaceFolder, "Expected temporary workspace folder to be open");
    const workDir = workspaceFolder.uri.fsPath;

    const txtFile = path.join(workDir, "notes.txt");
    const pyFile = path.join(workDir, "sample.py");
    const jsFile = path.join(workDir, "sample.js");
    const tsFile = path.join(workDir, "sample.ts");
    const goFile = path.join(workDir, "sample.go");
    const rsFile = path.join(workDir, "sample.rs");
    const csFile = path.join(workDir, "Sample.cs");
    const phpFile = path.join(workDir, "sample.php");
    const ktFile = path.join(workDir, "Sample.kt");
    const swiftFile = path.join(workDir, "sample.swift");
    const rbFile = path.join(workDir, "sample.rb");
    const rFile = path.join(workDir, "sample.R");
    const dartFile = path.join(workDir, "sample.dart");
    fs.writeFileSync(txtFile, "plain text\n");
    fs.writeFileSync(pyFile, "print('smart-f5-integration')\n");
    fs.writeFileSync(jsFile, "console.log('smart-f5-js');\n");
    fs.writeFileSync(tsFile, "const x: number = 1;\n");
    fs.writeFileSync(goFile, "package main\nfunc main() {}\n");
    fs.writeFileSync(rsFile, "fn main() {}\n");
    fs.writeFileSync(csFile, "Console.WriteLine(\"hi\");\n");
    fs.writeFileSync(phpFile, "<?php echo 'hi';\n");
    fs.writeFileSync(ktFile, "fun main() {}\n");
    fs.writeFileSync(swiftFile, "print(\"hi\")\n");
    fs.writeFileSync(rbFile, "puts 'hi'\n");
    fs.writeFileSync(rFile, "cat('hi\\n')\n");
    fs.writeFileSync(dartFile, "void main() {}\n");

    let exportsObj;

    try {
        await runTest("Integration: extension activates and registers Smart F5 commands", async () => {
            const ext = vscode.extensions.getExtension("Amrit.smart-f5");
            assert.ok(ext, "Extension Amrit.smart-f5 should be discoverable");
            exportsObj = await ext.activate();
            assert.equal(ext.isActive, true);

            const commands = await vscode.commands.getCommands(true);
            assert.ok(commands.includes("smart-f5.run"), "smart-f5.run registered");
            assert.ok(commands.includes("smart-f5.stop"), "smart-f5.stop registered");
            assert.ok(commands.includes("smart-f5.detectTools"), "smart-f5.detectTools registered");
        }, results);

        await runTest("Integration: configuration defaults including runInTerminal", async () => {
            const cfg = vscode.workspace.getConfiguration("smartF5");
            assert.equal(cfg.get("saveBeforeRun"), true);
            assert.equal(cfg.get("runInTerminal"), false);
            assert.equal(cfg.get("buildOutputDir"), "");
            assert.deepEqual(cfg.get("cCppCompilerArgs"), []);
            assert.deepEqual(cfg.get("javaCompilerArgs"), []);
            assert.deepEqual(cfg.get("pythonArgs"), []);
            assert.deepEqual(cfg.get("nodeArgs"), []);
            assert.deepEqual(cfg.get("typescriptArgs"), []);
            assert.deepEqual(cfg.get("goArgs"), []);
            assert.deepEqual(cfg.get("rustCompilerArgs"), []);
            assert.deepEqual(cfg.get("env"), {});
        }, results);

        await runTest("Integration: Run status bar item visibility for supported and unsupported files", async () => {
            assert.ok(exportsObj && exportsObj.statusBar, "Expected statusBar export from activate()");
            const { statusBar } = exportsObj;

            const txtDoc = await vscode.workspace.openTextDocument(txtFile);
            await vscode.window.showTextDocument(txtDoc);
            assert.equal(statusBar.isVisible, false);

            for (const supportedPath of [
                pyFile,
                jsFile,
                tsFile,
                goFile,
                rsFile,
                csFile,
                phpFile,
                ktFile,
                swiftFile,
                rbFile,
                rFile,
                dartFile
            ]) {
                const doc = await vscode.workspace.openTextDocument(supportedPath);
                await vscode.window.showTextDocument(doc);
                assert.equal(statusBar.isVisible, true, `Expected statusBar visible for ${supportedPath}`);
                assert.equal(statusBar.item.command, "smart-f5.run");
            }

            await vscode.window.showTextDocument(txtDoc);
            assert.equal(statusBar.isVisible, false);
        }, results);

        await runTest("Integration: Run status bar item command invokes smart-f5.run safely", async () => {
            const { statusBar } = exportsObj;
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            // Invoking smart-f5.run with no active editor is independent of local compilers/interpreters
            await vscode.commands.executeCommand(statusBar.item.command);
        }, results);

        await runTest("Integration: Stop command remains safe when idle", async () => {
            await vscode.commands.executeCommand("smart-f5.stop");
        }, results);
    } finally {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        const total = results.passed + results.failed + results.skipped;
        appendLog(
            `Integration summary: total=${total}, passed=${results.passed}, failed=${results.failed}, skipped=${results.skipped}, duration_ms=${Date.now() - suiteStart}\n`
        );
    }

    if (results.failed > 0) {
        throw new Error(`${results.failed} integration test(s) failed.`);
    }
}

module.exports = { run };
