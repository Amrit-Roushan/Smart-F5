const test = require("node:test");
const assert = require("node:assert/strict");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const extension = require("../../extension");

test.after(() => {
    mock.restore();
});

test("Baseline: activate registers expected commands and disposables", () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    assert.equal(context.subscriptions.length, 6);
    assert.ok(mock.state.commands.has("smart-f5.run"));
    assert.ok(mock.state.commands.has("smart-f5.stop"));
    assert.ok(mock.state.commands.has("smart-f5.detectTools"));
});

test("Baseline: smart-f5.run shows error when no active editor", async () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    await mock.state.commands.get("smart-f5.run")();
    assert.deepEqual(mock.state.errorMessages, [
        "Smart F5: No active source file open."
    ]);
});

test("Baseline: smart-f5.run shows error for untitled document", async () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    mock.state.activeTextEditor = {
        document: {
            isUntitled: true,
            fileName: "Untitled-1",
            languageId: "plaintext",
            uri: { scheme: "untitled" }
        }
    };

    await mock.state.commands.get("smart-f5.run")();
    assert.deepEqual(mock.state.errorMessages, [
        "Smart F5: No active source file open."
    ]);
});

test("Baseline: smart-f5.run warns on unsupported file extension", async () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    mock.state.activeTextEditor = {
        document: {
            isUntitled: false,
            isDirty: false,
            fileName: "C:\\temp\\notes.txt",
            languageId: "plaintext",
            uri: { scheme: "file" },
            save: async () => true
        }
    };

    await mock.state.commands.get("smart-f5.run")();
    assert.equal(mock.state.warningMessages.length, 1);
    assert.match(mock.state.warningMessages[0], /Unsupported file type "\.txt"/);
});

test("Baseline: smart-f5.run respects smartF5.saveBeforeRun setting", async () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    let saveCalls = 0;
    mock.state.activeTextEditor = {
        document: {
            isUntitled: false,
            isDirty: true,
            fileName: "C:\\temp\\notes.txt",
            languageId: "plaintext",
            uri: { scheme: "file" },
            save: async () => {
                saveCalls += 1;
                return true;
            }
        }
    };

    mock.state.configs.smartF5.saveBeforeRun = false;
    await mock.state.commands.get("smart-f5.run")();
    assert.equal(saveCalls, 0);

    mock.state.configs.smartF5.saveBeforeRun = true;
    await mock.state.commands.get("smart-f5.run")();
    assert.equal(saveCalls, 1);
});

test("Baseline: smart-f5.stop and deactivate are safe when idle", async () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    await mock.state.commands.get("smart-f5.stop")();
    extension.deactivate();
    assert.equal(mock.state.errorMessages.length, 0);
});

test("Baseline: smart-f5.detectTools outputs report and shows info message", async () => {
    mock.reset();
    const context = { subscriptions: [] };
    extension.activate(context);

    await mock.state.commands.get("smart-f5.detectTools")();
    const output = mock.state.outputLines.join("");
    assert.match(output, /Smart F5 Tool Detector/);
    assert.match(output, /C Compiler \(gcc\)/);
    assert.match(output, /C\+\+ Compiler \(g\+\+\)/);
    assert.match(output, /Java JDK \(javac\)/);
    assert.match(output, /Python Interpreter/);
    assert.deepEqual(mock.state.infoMessages, [
        "Smart F5: Tool detection complete. See Output Channel."
    ]);
});
