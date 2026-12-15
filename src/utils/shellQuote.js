const path = require("path");
const platform = require("./platform");

/**
 * Determines the shell family from a shell executable path.
 * @param {string | undefined} shellPath
 * @param {string} [platformOverride]
 * @returns {"powershell" | "cmd" | "fish" | "posix"}
 */
function detectShellKind(shellPath, platformOverride) {
    if (shellPath) {
        const base = String(shellPath).split(/[\\/]/).pop().toLowerCase();
        if (base.includes("pwsh") || base.includes("powershell")) {
            return "powershell";
        }
        if (base === "cmd" || base === "cmd.exe") {
            return "cmd";
        }
        if (base === "fish" || base === "fish.exe") {
            return "fish";
        }
        if (
            base.includes("bash") ||
            base.includes("zsh") ||
            base === "sh" ||
            base === "dash" ||
            base === "ash"
        ) {
            return "posix";
        }
    }
    return platform.isWindows(platformOverride) ? "powershell" : "posix";
}

/**
 * Safely quotes a single command or argument token for the target shell.
 * @param {string} value
 * @param {"powershell" | "cmd" | "fish" | "posix"} shellKind
 * @returns {string}
 */
function quoteForShell(value, shellKind) {
    const str = String(value);
    if (/[\r\n\0]/.test(str)) {
        throw new Error(`Cannot safely quote argument containing control characters for ${shellKind}.`);
    }

    switch (shellKind) {
        case "powershell":
            return `'${str.replace(/'/g, "''")}'`;
        case "cmd": {
            if (str.includes('"')) {
                throw new Error('Cannot safely quote argument containing \'"\' for cmd.exe.');
            }
            if (str.length === 0) {
                return '""';
            }
            return str
                .split("%")
                .map((segment) => {
                    if (segment.length === 0) return "";
                    const escapedBackslashes = segment.replace(/(\\+)$/, "$1$1");
                    return `"${escapedBackslashes}"`;
                })
                .join("^%");
        }
        case "fish":
            return `'${str.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
        case "posix":
        default:
            return `'${str.replace(/'/g, `'\\''`)}'`;
    }
}

/**
 * Builds a safely quoted terminal command line for the target shell.
 * @param {string} command
 * @param {string[]} [args]
 * @param {{ shellPath?: string, shellKind?: "powershell" | "cmd" | "fish" | "posix", platform?: string }} [options]
 * @returns {string}
 */
function buildTerminalCommand(command, args = [], options = {}) {
    const shellKind =
        options.shellKind || detectShellKind(options.shellPath, options.platform);
    const quotedParts = [command, ...args].map((part) => quoteForShell(part, shellKind));

    if (shellKind === "powershell") {
        return `& ${quotedParts.join(" ")}`;
    }
    return quotedParts.join(" ");
}

module.exports = {
    detectShellKind,
    quoteForShell,
    buildTerminalCommand
};
