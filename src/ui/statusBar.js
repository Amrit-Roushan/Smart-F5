const path = require("path");
const vscode = require("vscode");
const { detectLanguage } = require("../detection/toolDetector");

/**
 * Determines whether the given text editor holds a supported Smart F5 source file.
 * @param {vscode.TextEditor | undefined} editor
 * @returns {boolean}
 */
function isSupportedEditor(editor) {
    if (!editor || !editor.document || editor.document.isUntitled) {
        return false;
    }
    const uri = editor.document.uri;
    if (uri && uri.scheme && uri.scheme !== "file") {
        return false;
    }
    const ext = path.extname(editor.document.fileName || "").toLowerCase();
    return detectLanguage(editor.document.languageId, ext) !== null;
}

class RunStatusBar {
    constructor() {
        this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.item.text = "$(play) Smart F5";
        this.item.tooltip = "Smart F5: Build & Run (F5)";
        this.item.command = "smart-f5.run";
        this.isVisible = false;

        this._disposables = [
            this.item,
            vscode.window.onDidChangeActiveTextEditor((editor) => {
                this.update(editor);
            }),
            vscode.workspace.onDidChangeTextDocument((event) => {
                const active = vscode.window.activeTextEditor;
                if (active && event && event.document === active.document) {
                    this.update(active);
                }
            })
        ];

        this.update(vscode.window.activeTextEditor);
    }

    /**
     * Updates status bar visibility for the provided (or active) editor.
     * @param {vscode.TextEditor | undefined} [editor]
     * @returns {boolean}
     */
    update(editor = vscode.window.activeTextEditor) {
        const supported = isSupportedEditor(editor);
        if (supported) {
            this.item.show();
        } else {
            this.item.hide();
        }
        this.isVisible = supported;
        return supported;
    }

    dispose() {
        while (this._disposables.length > 0) {
            const d = this._disposables.pop();
            if (d && typeof d.dispose === "function") {
                d.dispose();
            }
        }
        this.isVisible = false;
    }
}

module.exports = {
    RunStatusBar,
    isSupportedEditor
};
