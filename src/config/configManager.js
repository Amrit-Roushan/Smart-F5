const path = require("path");
const vscode = require("vscode");

/**
 * Substitutes supported Smart F5 variables in a string value:
 * - `${workspaceFolder}`
 * - `${fileDirname}`
 * - `${fileBasenameNoExtension}`
 *
 * Returns an error if `${workspaceFolder}` is referenced when no workspace folder is open.
 * @param {string} rawValue
 * @param {{
 *   workspaceFolder?: string,
 *   fileDirname: string,
 *   fileBasenameNoExtension: string
 * }} context
 * @returns {{ value: string | null, error: string | null }}
 */
function resolveVariables(rawValue, context) {
    if (typeof rawValue !== "string") {
        return { value: null, error: "Expected a string value." };
    }

    if (rawValue.includes("${workspaceFolder}") && !context.workspaceFolder) {
        return {
            value: null,
            error: "Setting references ${workspaceFolder}, but no workspace folder is open."
        };
    }

    const resolved = rawValue
        .replace(/\$\{workspaceFolder\}/g, context.workspaceFolder || "")
        .replace(/\$\{fileDirname\}/g, context.fileDirname || "")
        .replace(/\$\{fileBasenameNoExtension\}/g, context.fileBasenameNoExtension || "");

    return { value: resolved, error: null };
}

/**
 * Resolves a path setting (supporting variables and relative paths).
 * Relative paths resolve against `workspaceFolder` when available, otherwise `fileDirname`.
 * Empty strings remain `""` to preserve default auto-detection / source-dir behavior.
 * @param {unknown} rawValue
 * @param {{
 *   workspaceFolder?: string,
 *   fileDirname: string,
 *   fileBasenameNoExtension: string
 * }} context
 * @param {string} settingName
 * @returns {{ value: string, error: string | null, warning: string | null }}
 */
function resolvePathSetting(rawValue, context, settingName) {
    if (rawValue === undefined || rawValue === null || rawValue === "") {
        return { value: "", error: null, warning: null };
    }
    if (typeof rawValue !== "string") {
        return {
            value: "",
            error: null,
            warning: `Ignoring invalid "${settingName}" setting (expected string).`
        };
    }

    const trimmed = rawValue.trim();
    if (!trimmed) {
        return { value: "", error: null, warning: null };
    }

    const sub = resolveVariables(trimmed, context);
    if (sub.error || sub.value === null) {
        return {
            value: "",
            error: `"${settingName}": ${sub.error}`,
            warning: null
        };
    }

    const baseDir = context.workspaceFolder || context.fileDirname;
    const resolvedPath = path.isAbsolute(sub.value)
        ? path.normalize(sub.value)
        : path.resolve(baseDir, sub.value);

    return { value: resolvedPath, error: null, warning: null };
}

/**
 * Validates an additive argument array setting.
 * @param {unknown} rawValue
 * @param {string} settingName
 * @returns {{ value: string[], warning: string | null }}
 */
function validateArgArray(rawValue, settingName) {
    if (rawValue === undefined || rawValue === null) {
        return { value: [], warning: null };
    }
    if (!Array.isArray(rawValue)) {
        return {
            value: [],
            warning: `Ignoring invalid "${settingName}" setting (expected string array).`
        };
    }

    const valid = [];
    let dropped = 0;
    for (const item of rawValue) {
        if (typeof item === "string") {
            valid.push(item);
        } else {
            dropped += 1;
        }
    }

    return {
        value: valid,
        warning: dropped > 0
            ? `Ignored ${dropped} non-string item(s) in "${settingName}".`
            : null
    };
}

/**
 * Validates and resolves a string-to-string runtime environment variable map.
 * @param {unknown} rawValue
 * @param {{
 *   workspaceFolder?: string,
 *   fileDirname: string,
 *   fileBasenameNoExtension: string
 * }} context
 * @param {string} settingName
 * @returns {{ value: Record<string, string>, errors: string[], warnings: string[] }}
 */
function validateEnvMap(rawValue, context, settingName) {
    /** @type {Record<string, string>} */
    const env = {};
    const errors = [];
    const warnings = [];

    if (rawValue === undefined || rawValue === null) {
        return { value: env, errors, warnings };
    }
    if (typeof rawValue !== "object" || Array.isArray(rawValue)) {
        warnings.push(`Ignoring invalid "${settingName}" setting (expected string-to-string object).`);
        return { value: env, errors, warnings };
    }

    for (const [key, val] of Object.entries(rawValue)) {
        if (typeof val !== "string") {
            warnings.push(`Ignoring non-string value for "${settingName}.${key}".`);
            continue;
        }
        const sub = resolveVariables(val, context);
        if (sub.error || sub.value === null) {
            errors.push(`"${settingName}.${key}": ${sub.error}`);
            continue;
        }
        env[key] = sub.value;
    }

    return { value: env, errors, warnings };
}

class ConfigManager {
    /**
     * @param {{
     *   getConfiguration?: typeof vscode.workspace.getConfiguration,
     *   getWorkspaceFolder?: (uri: vscode.Uri) => string
     * }} [deps]
     */
    constructor(deps = {}) {
        this._getConfiguration =
            deps.getConfiguration ||
            ((section, scope) => vscode.workspace.getConfiguration(section, scope));
        this._getWorkspaceFolder =
            deps.getWorkspaceFolder ||
            ((uri) => {
                if (vscode.workspace.getWorkspaceFolder && uri) {
                    const folder = vscode.workspace.getWorkspaceFolder(uri);
                    if (folder && folder.uri && folder.uri.fsPath) {
                        return folder.uri.fsPath;
                    }
                }
                const folders = vscode.workspace.workspaceFolders;
                if (Array.isArray(folders) && folders.length > 0 && folders[0].uri) {
                    return folders[0].uri.fsPath || "";
                }
                return "";
            });
    }

    /**
     * Reads, resolves, and validates Smart F5 configuration for the given document.
     * @param {vscode.TextDocument} document
     * @returns {{
     *   saveBeforeRun: boolean,
     *   runInTerminal: boolean,
     *   tools: {
     *     cCompilerPath: string,
     *     cppCompilerPath: string,
     *     javaCompilerPath: string,
     *     javaRuntimePath: string,
     *     pythonPath: string,
     *     nodePath: string,
     *     typescriptRunnerPath: string,
     *     goPath: string,
     *     rustCompilerPath: string,
     *     dotnetPath: string,
     *     phpPath: string,
     *     kotlinCompilerPath: string,
     *     swiftPath: string,
     *     rubyPath: string,
     *     rscriptPath: string,
     *     dartPath: string
     *   },
     *   args: {
     *     cCppCompilerArgs: string[],
     *     javaCompilerArgs: string[],
     *     pythonArgs: string[],
     *     nodeArgs: string[],
     *     typescriptArgs: string[],
     *     goArgs: string[],
     *     rustCompilerArgs: string[],
     *     csharpArgs: string[],
     *     phpArgs: string[],
     *     kotlinCompilerArgs: string[],
     *     swiftArgs: string[],
     *     rubyArgs: string[],
     *     rArgs: string[],
     *     dartArgs: string[]
     *   },
     *   buildOutputDir: string,
     *   env: Record<string, string>,
     *   errors: string[],
     *   warnings: string[]
     * }}
     */
    getExecutionConfig(document) {
        const config = this._getConfiguration("smartF5", document && document.uri);
        const filePath = (document && document.fileName) || "";
        const ext = path.extname(filePath);
        const context = {
            workspaceFolder: this._getWorkspaceFolder(document && document.uri) || "",
            fileDirname: filePath ? path.dirname(filePath) : "",
            fileBasenameNoExtension: filePath ? path.basename(filePath, ext) : ""
        };

        const errors = [];
        const warnings = [];

        const saveBeforeRunRaw = config.get("saveBeforeRun", true);
        const saveBeforeRun = typeof saveBeforeRunRaw === "boolean" ? saveBeforeRunRaw : true;

        const runInTerminalRaw = config.get("runInTerminal", false);
        const runInTerminal = typeof runInTerminalRaw === "boolean" ? runInTerminalRaw : false;

        const cCompiler = resolvePathSetting(
            config.get("cCompilerPath", ""),
            context,
            "smartF5.cCompilerPath"
        );
        const cppCompiler = resolvePathSetting(
            config.get("cppCompilerPath", ""),
            context,
            "smartF5.cppCompilerPath"
        );
        const javaCompiler = resolvePathSetting(
            config.get("javaCompilerPath", ""),
            context,
            "smartF5.javaCompilerPath"
        );
        const javaRuntime = resolvePathSetting(
            config.get("javaRuntimePath", ""),
            context,
            "smartF5.javaRuntimePath"
        );
        const python = resolvePathSetting(
            config.get("pythonPath", ""),
            context,
            "smartF5.pythonPath"
        );
        const node = resolvePathSetting(
            config.get("nodePath", ""),
            context,
            "smartF5.nodePath"
        );
        const typescriptRunner = resolvePathSetting(
            config.get("typescriptRunnerPath", ""),
            context,
            "smartF5.typescriptRunnerPath"
        );
        const go = resolvePathSetting(
            config.get("goPath", ""),
            context,
            "smartF5.goPath"
        );
        const rustCompiler = resolvePathSetting(
            config.get("rustCompilerPath", ""),
            context,
            "smartF5.rustCompilerPath"
        );
        const dotnet = resolvePathSetting(
            config.get("dotnetPath", ""),
            context,
            "smartF5.dotnetPath"
        );
        const php = resolvePathSetting(
            config.get("phpPath", ""),
            context,
            "smartF5.phpPath"
        );
        const kotlinCompiler = resolvePathSetting(
            config.get("kotlinCompilerPath", ""),
            context,
            "smartF5.kotlinCompilerPath"
        );
        const swift = resolvePathSetting(
            config.get("swiftPath", ""),
            context,
            "smartF5.swiftPath"
        );
        const ruby = resolvePathSetting(
            config.get("rubyPath", ""),
            context,
            "smartF5.rubyPath"
        );
        const rscript = resolvePathSetting(
            config.get("rscriptPath", ""),
            context,
            "smartF5.rscriptPath"
        );
        const dart = resolvePathSetting(
            config.get("dartPath", ""),
            context,
            "smartF5.dartPath"
        );
        const buildOutputDir = resolvePathSetting(
            config.get("buildOutputDir", ""),
            context,
            "smartF5.buildOutputDir"
        );

        for (const item of [
            cCompiler,
            cppCompiler,
            javaCompiler,
            javaRuntime,
            python,
            node,
            typescriptRunner,
            go,
            rustCompiler,
            dotnet,
            php,
            kotlinCompiler,
            swift,
            ruby,
            rscript,
            dart,
            buildOutputDir
        ]) {
            if (item.error) errors.push(item.error);
            if (item.warning) warnings.push(item.warning);
        }

        const cCppArgs = validateArgArray(
            config.get("cCppCompilerArgs", []),
            "smartF5.cCppCompilerArgs"
        );
        const javaArgs = validateArgArray(
            config.get("javaCompilerArgs", []),
            "smartF5.javaCompilerArgs"
        );
        const pythonArgs = validateArgArray(
            config.get("pythonArgs", []),
            "smartF5.pythonArgs"
        );
        const nodeArgs = validateArgArray(
            config.get("nodeArgs", []),
            "smartF5.nodeArgs"
        );
        const typescriptArgs = validateArgArray(
            config.get("typescriptArgs", []),
            "smartF5.typescriptArgs"
        );
        const goArgs = validateArgArray(
            config.get("goArgs", []),
            "smartF5.goArgs"
        );
        const rustCompilerArgs = validateArgArray(
            config.get("rustCompilerArgs", []),
            "smartF5.rustCompilerArgs"
        );
        const csharpArgs = validateArgArray(
            config.get("csharpArgs", []),
            "smartF5.csharpArgs"
        );
        const phpArgs = validateArgArray(
            config.get("phpArgs", []),
            "smartF5.phpArgs"
        );
        const kotlinCompilerArgs = validateArgArray(
            config.get("kotlinCompilerArgs", []),
            "smartF5.kotlinCompilerArgs"
        );
        const swiftArgs = validateArgArray(
            config.get("swiftArgs", []),
            "smartF5.swiftArgs"
        );
        const rubyArgs = validateArgArray(
            config.get("rubyArgs", []),
            "smartF5.rubyArgs"
        );
        const rArgs = validateArgArray(
            config.get("rArgs", []),
            "smartF5.rArgs"
        );
        const dartArgs = validateArgArray(
            config.get("dartArgs", []),
            "smartF5.dartArgs"
        );

        for (const item of [
            cCppArgs,
            javaArgs,
            pythonArgs,
            nodeArgs,
            typescriptArgs,
            goArgs,
            rustCompilerArgs,
            csharpArgs,
            phpArgs,
            kotlinCompilerArgs,
            swiftArgs,
            rubyArgs,
            rArgs,
            dartArgs
        ]) {
            if (item.warning) warnings.push(item.warning);
        }

        const envRes = validateEnvMap(config.get("env", {}), context, "smartF5.env");
        errors.push(...envRes.errors);
        warnings.push(...envRes.warnings);

        return {
            saveBeforeRun,
            runInTerminal,
            tools: {
                cCompilerPath: cCompiler.value,
                cppCompilerPath: cppCompiler.value,
                javaCompilerPath: javaCompiler.value,
                javaRuntimePath: javaRuntime.value,
                pythonPath: python.value,
                nodePath: node.value,
                typescriptRunnerPath: typescriptRunner.value,
                goPath: go.value,
                rustCompilerPath: rustCompiler.value,
                dotnetPath: dotnet.value,
                phpPath: php.value,
                kotlinCompilerPath: kotlinCompiler.value,
                swiftPath: swift.value,
                rubyPath: ruby.value,
                rscriptPath: rscript.value,
                dartPath: dart.value
            },
            args: {
                cCppCompilerArgs: cCppArgs.value,
                javaCompilerArgs: javaArgs.value,
                pythonArgs: pythonArgs.value,
                nodeArgs: nodeArgs.value,
                typescriptArgs: typescriptArgs.value,
                goArgs: goArgs.value,
                rustCompilerArgs: rustCompilerArgs.value,
                csharpArgs: csharpArgs.value,
                phpArgs: phpArgs.value,
                kotlinCompilerArgs: kotlinCompilerArgs.value,
                swiftArgs: swiftArgs.value,
                rubyArgs: rubyArgs.value,
                rArgs: rArgs.value,
                dartArgs: dartArgs.value
            },
            buildOutputDir: buildOutputDir.value,
            env: envRes.value,
            errors,
            warnings
        };
    }
}

module.exports = {
    ConfigManager,
    resolveVariables,
    resolvePathSetting,
    validateArgArray,
    validateEnvMap
};
