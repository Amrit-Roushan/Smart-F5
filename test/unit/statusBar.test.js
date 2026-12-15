const test = require("node:test");
const assert = require("node:assert/strict");
const { installVscodeMock } = require("./vscodeMock");

const mock = installVscodeMock();
const { RunStatusBar, isSupportedEditor } = require("../../src/ui/statusBar");

test.after(() => {
    mock.restore();
});

function createEditor(filePath, languageId, options = {}) {
    return {
        document: {
            isUntitled: options.isUntitled ?? false,
            isDirty: false,
            fileName: filePath,
            languageId,
            uri: { scheme: options.scheme ?? "file" }
        }
    };
}

test("RunStatusBar: isSupportedEditor checks supported languages, extensions, and file URI", () => {
    assert.equal(isSupportedEditor(undefined), false);
    assert.equal(isSupportedEditor(createEditor("Untitled-1", "python", { isUntitled: true })), false);
    assert.equal(isSupportedEditor(createEditor("git:/a.py", "python", { scheme: "git" })), false);
    assert.equal(isSupportedEditor(createEditor("C:\\a\\notes.txt", "plaintext")), false);

    assert.equal(isSupportedEditor(createEditor("C:\\a\\main.c", "c")), true);
    assert.equal(isSupportedEditor(createEditor("C:\\a\\main.cpp", "cpp")), true);
    assert.equal(isSupportedEditor(createEditor("C:\\a\\Main.java", "java")), true);
    assert.equal(isSupportedEditor(createEditor("C:\\a\\app.py", "python")), true);
});

test("RunStatusBar: toggles visibility on active editor and document changes and disposes cleanly", () => {
    mock.reset();
    mock.state.activeTextEditor = createEditor("C:\\a\\notes.txt", "plaintext");

    const sb = new RunStatusBar();
    assert.equal(mock.state.statusBarItems.length, 1);
    const item = mock.state.statusBarItems[0];

    assert.equal(item.command, "smart-f5.run");
    assert.equal(item.visible, false);
    assert.equal(sb.isVisible, false);

    // Switch to supported Python file
    const pyEditor = createEditor("C:\\a\\app.py", "python");
    mock.state.activeTextEditor = pyEditor;
    for (const listener of mock.state.activeEditorListeners) {
        listener(pyEditor);
    }
    assert.equal(item.visible, true);
    assert.equal(sb.isVisible, true);

    // Document language changes to plaintext
    pyEditor.document.languageId = "plaintext";
    pyEditor.document.fileName = "C:\\a\\notes.txt";
    for (const listener of mock.state.textDocChangeListeners) {
        listener({ document: pyEditor.document });
    }
    assert.equal(item.visible, false);
    assert.equal(sb.isVisible, false);

    sb.dispose();
    assert.equal(item.disposed, true);
    assert.equal(mock.state.activeEditorListeners.size, 0);
    assert.equal(mock.state.textDocChangeListeners.size, 0);
});
