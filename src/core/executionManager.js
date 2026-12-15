const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const platform = require("../utils/platform");
const { detectLanguage, parseJavaFile } = require("../detection/toolDetector");
const { ConfigManager } = require("../config/configManager");

const SEPARATOR = "----------------------------------------";

class ExecutionManager {
    /**
     * @param {{
     *   outputChannel: vscode.OutputChannel,
     *   processManager: import("./processManager").ProcessManager,
     *   toolDetector: import("../detection/toolDetector").ToolDetector,
     *   terminalRunner?: import("../terminal/terminalRunner").TerminalRunner | null,
     *   configManager?: import("../config/configManager").ConfigManager | null
     * }} deps
     */
    constructor({ outputChannel, processManager, toolDetector, terminalRunner = null, configManager = null }) {
        this.outputChannel = outputChannel;
        this.processManager = processManager;
        this.toolDetector = toolDetector;
        this.terminalRunner = terminalRunner;
        this.configManager = configManager || new ConfigManager();
        this._transitionQueue = Promise.resolve();
        this._pendingSessionId = null;
    }

    /**
     * Serializes stop/start transitions so concurrent F5 or Stop calls cannot race.
     * @template T
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    _enqueueTransition(fn) {
        const next = this._transitionQueue.then(fn, fn);
        this._transitionQueue = next.then(
            () => undefined,
            () => undefined
        );
        return next;
    }

    /**
     * Main execution entry point for `smart-f5.run`.
     * Allows superseding an active run while serializing process cleanup.
     * @returns {Promise<void>}
     */
    async runActiveFile() {
        const sessionId = this.processManager.beginSession();
        this._pendingSessionId = sessionId;

        try {
            await this._enqueueTransition(async () => {
                await this.processManager.stopActiveProcess();
                if (this.terminalRunner) {
                    this.terminalRunner.stop();
                }
            });

            if (!this.processManager.isCurrentSession(sessionId)) {
                return;
            }

            const editor = vscode.window.activeTextEditor;
            if (
                !editor ||
                !editor.document ||
                editor.document.isUntitled ||
                (editor.document.uri && editor.document.uri.scheme && editor.document.uri.scheme !== "file")
            ) {
                vscode.window.showErrorMessage("Smart F5: No active source file open.");
                return;
            }

            const config = this.configManager.getExecutionConfig(editor.document);
            if (config.errors.length > 0) {
                this.outputChannel.clear();
                this.outputChannel.show(true);
                for (const err of config.errors) {
                    this.outputChannel.appendLine(`[Smart F5] Configuration error: ${err}`);
                }
                vscode.window.showErrorMessage(`Smart F5: ${config.errors[0]}`);
                return;
            }

            if (config.saveBeforeRun && editor.document.isDirty) {
                const saved = await editor.document.save();
                if (!this.processManager.isCurrentSession(sessionId)) {
                    return;
                }
                if (!saved) {
                    vscode.window.showWarningMessage("Smart F5: File save was cancelled. Execution aborted.");
                    return;
                }
            }

            const filePath = editor.document.fileName;
            const ext = path.extname(filePath).toLowerCase();
            const dir = path.dirname(filePath);
            const base = path.basename(filePath, ext);
            const lang = detectLanguage(editor.document.languageId, ext);

            if (!lang) {
                vscode.window.showWarningMessage(
                    `Smart F5: Unsupported file type "${ext}". Supported: C, C++, Java, Python, JavaScript, TypeScript, Go, Rust, C#, PHP, Kotlin, Swift, Ruby, R, Dart.`
                );
                return;
            }

            this.outputChannel.clear();
            this.outputChannel.show(true);
            for (const warn of config.warnings) {
                this.outputChannel.appendLine(`[Smart F5] Configuration warning: ${warn}`);
            }

            switch (lang) {
                case "cpp":
                    await this._handleCpp(filePath, dir, base, ext, sessionId, config);
                    break;
                case "c":
                    await this._handleC(filePath, dir, base, ext, sessionId, config);
                    break;
                case "java":
                    await this._handleJava(filePath, dir, sessionId, config);
                    break;
                case "python":
                    await this._handlePython(filePath, dir, sessionId, config);
                    break;
                case "javascript":
                    await this._handleJavaScript(filePath, dir, sessionId, config);
                    break;
                case "typescript":
                    await this._handleTypeScript(filePath, dir, sessionId, config);
                    break;
                case "go":
                    await this._handleGo(filePath, dir, sessionId, config);
                    break;
                case "rust":
                    await this._handleRust(filePath, dir, base, ext, sessionId, config);
                    break;
                case "csharp":
                    await this._handleCSharp(filePath, dir, sessionId, config);
                    break;
                case "php":
                    await this._handlePhp(filePath, dir, sessionId, config);
                    break;
                case "kotlin":
                    await this._handleKotlin(filePath, dir, base, ext, sessionId, config);
                    break;
                case "swift":
                    await this._handleSwift(filePath, dir, sessionId, config);
                    break;
                case "ruby":
                    await this._handleRuby(filePath, dir, sessionId, config);
                    break;
                case "r":
                    await this._handleR(filePath, dir, sessionId, config);
                    break;
                case "dart":
                    await this._handleDart(filePath, dir, sessionId, config);
                    break;
            }
        } finally {
            if (this._pendingSessionId === sessionId) {
                this._pendingSessionId = null;
            }
        }
    }

    /**
     * Stops any active compilation/execution process and invalidates pending execution sessions.
     * @param {{ silent?: boolean }} [options]
     * @returns {Promise<boolean>}
     */
    async stop(options = {}) {
        const hadPending = this._pendingSessionId !== null;
        this._pendingSessionId = null;
        this.processManager.invalidateSession();

        const stopped = await this._enqueueTransition(async () => {
            const stoppedProcess = await this.processManager.stopActiveProcess();
            const stoppedTerminal = this.terminalRunner ? this.terminalRunner.stop() : false;
            return stoppedProcess || stoppedTerminal;
        });

        const cancelled = stopped || hadPending;
        if (cancelled && !options.silent) {
            try {
                this.outputChannel.appendLine("[Smart F5] Process stopped.");
            } catch {
                // Output channel may already be disposed during extension deactivation
            }
        }
        return cancelled;
    }

    /**
     * Runs asynchronous tool detection and displays the summary in the Output Channel.
     * @returns {Promise<{
     *   gcc: string | null,
     *   gpp: string | null,
     *   javaJdk: { folder: string, javac: string, java: string } | null,
     *   python: string | null
     * }>}
     */
    async detectTools() {
        const results = await this.toolDetector.detectAllTools(true);

        const report = [
            "========================================",
            "          Smart F5 Tool Detector        ",
            "========================================",
            `C Compiler (gcc)        : ${results.gcc || "NOT FOUND"}`,
            `C++ Compiler (g++)      : ${results.gpp || "NOT FOUND"}`,
            `Java JDK (javac)        : ${results.javaJdk ? results.javaJdk.javac : "NOT FOUND"}`,
            `Java Runtime (java)     : ${results.javaJdk ? results.javaJdk.java : "NOT FOUND"}`,
            `Python Interpreter      : ${results.python || "NOT FOUND"}`,
            `Node.js Runtime (node)  : ${results.node || "NOT FOUND"}`,
            `TypeScript (tsx/ts-node): ${results.tsRunner || "NOT FOUND"}`,
            `Go Toolchain (go)       : ${results.go || "NOT FOUND"}`,
            `Rust Compiler (rustc)   : ${results.rustc || "NOT FOUND"}`,
            `C# SDK (dotnet)         : ${results.dotnet || "NOT FOUND"}`,
            `PHP Runtime (php)       : ${results.php || "NOT FOUND"}`,
            `Kotlin Compiler (kotlinc): ${results.kotlinc || "NOT FOUND"}`,
            `Swift Toolchain (swift) : ${results.swift || "NOT FOUND"}`,
            `Ruby Interpreter (ruby) : ${results.ruby || "NOT FOUND"}`,
            `R Runtime (Rscript)     : ${results.rscript || "NOT FOUND"}`,
            `Dart SDK (dart)         : ${results.dart || "NOT FOUND"}`,
            "========================================"
        ].join("\n");

        this.outputChannel.clear();
        this.outputChannel.appendLine(report);
        this.outputChannel.show(true);

        vscode.window.showInformationMessage("Smart F5: Tool detection complete. See Output Channel.");
        return results;
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {string} base
     * @param {string} ext
     * @param {number} sessionId
     */
    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {string} base
     * @param {string} ext
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleCpp(filePath, dir, base, ext, sessionId, config) {
        this.outputChannel.appendLine(`[Smart F5] Detected: C++ (${base}${ext})`);
        const resolved = await this.toolDetector.resolveCppCompiler(config.tools.cppCompilerPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("C++ Compiler", resolved.invalidConfiguredPath);
            return;
        }
        if (!resolved.tool) {
            this._showMissingToolError("C++ Compiler (g++ / clang++)", [
                "C:\\msys64\\ucrt64\\bin\\g++.exe",
                "C:\\MinGW\\bin\\g++.exe",
                "System PATH"
            ]);
            return;
        }
        await this._compileAndRunNative(resolved.tool, filePath, dir, base, sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {string} base
     * @param {string} ext
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleC(filePath, dir, base, ext, sessionId, config) {
        this.outputChannel.appendLine(`[Smart F5] Detected: C (${base}${ext})`);
        const resolved = await this.toolDetector.resolveCCompiler(config.tools.cCompilerPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("C Compiler", resolved.invalidConfiguredPath);
            return;
        }
        if (!resolved.tool) {
            this._showMissingToolError("C Compiler (gcc / clang)", [
                "C:\\msys64\\ucrt64\\bin\\gcc.exe",
                "C:\\MinGW\\bin\\gcc.exe",
                "System PATH"
            ]);
            return;
        }
        await this._compileAndRunNative(resolved.tool, filePath, dir, base, sessionId, config);
    }

    /**
     * Shared build-and-run pipeline for single-file C and C++ programs.
     * @param {string} compiler
     * @param {string} filePath
     * @param {string} dir
     * @param {string} base
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _compileAndRunNative(compiler, filePath, dir, base, sessionId, config) {
        if (!this.processManager.isCurrentSession(sessionId)) return;

        const buildDir = config.buildOutputDir || dir;
        if (config.buildOutputDir) {
            fs.mkdirSync(buildDir, { recursive: true });
        }

        this.outputChannel.appendLine(`[Smart F5] Compiler: ${compiler}`);
        const exePath = path.join(buildDir, platform.withExecutableExtension(base));
        this.outputChannel.appendLine("[Smart F5] Building...");

        const compilerDir = path.dirname(compiler);
        const compileArgs = ["-g", filePath, "-o", exePath, ...config.args.cCppCompilerArgs];
        const compileResult = await this.processManager.runBuffered(
            compiler,
            compileArgs,
            { cwd: dir, extraPath: compilerDir, env: config.env, sessionId }
        );

        if (compileResult.stopped || !this.processManager.isCurrentSession(sessionId)) {
            return;
        }

        if (compileResult.code !== 0) {
            this.outputChannel.appendLine("[Smart F5] Build failed.");
            this.outputChannel.appendLine(SEPARATOR);
            this.outputChannel.appendLine(
                compileResult.stderr || compileResult.stdout || "Unknown compilation error."
            );
            this.outputChannel.appendLine(SEPARATOR);
            vscode.window.showErrorMessage("Smart F5: Build failed. Check Output Channel.");
            return;
        }

        this.outputChannel.appendLine("[Smart F5] Build successful.");
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        await this._streamExecution(exePath, [], dir, compilerDir, sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleJava(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveJavaJdk(
            config.tools.javaCompilerPath,
            config.tools.javaRuntimePath
        );
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Java JDK tool", resolved.invalidConfiguredPath);
            return;
        }
        const javaJdk = resolved.tool;
        if (!javaJdk || !javaJdk.javac || !javaJdk.java) {
            this._showMissingToolError("Java Development Kit (javac & java)", [
                "C:\\Program Files\\Eclipse Adoptium\\jdk*\\bin",
                "C:\\Program Files\\Java\\jdk*\\bin",
                "JAVA_HOME environment variable",
                "System PATH"
            ]);
            return;
        }

        const buildDir = config.buildOutputDir || "";
        if (buildDir) {
            fs.mkdirSync(buildDir, { recursive: true });
        }

        const javaInfo = parseJavaFile(filePath);
        this.outputChannel.appendLine(`[Smart F5] Detected: Java (${javaInfo.mainClass}.java)`);
        this.outputChannel.appendLine(`[Smart F5] Compiler: ${javaJdk.javac}`);
        this.outputChannel.appendLine("[Smart F5] Building...");

        const javacArgs = buildDir
            ? ["-g", "-d", buildDir, filePath, ...config.args.javaCompilerArgs]
            : ["-g", filePath, ...config.args.javaCompilerArgs];

        const compileResult = await this.processManager.runBuffered(
            javaJdk.javac,
            javacArgs,
            { cwd: dir, env: config.env, sessionId }
        );

        if (compileResult.stopped || !this.processManager.isCurrentSession(sessionId)) {
            return;
        }

        if (compileResult.code !== 0) {
            this.outputChannel.appendLine("[Smart F5] Build failed.");
            this.outputChannel.appendLine(SEPARATOR);
            this.outputChannel.appendLine(
                compileResult.stderr || compileResult.stdout || "Unknown compilation error."
            );
            this.outputChannel.appendLine(SEPARATOR);
            vscode.window.showErrorMessage("Smart F5: Java build failed. Check Output Channel.");
            return;
        }

        this.outputChannel.appendLine("[Smart F5] Build successful.");
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const classpath = buildDir || javaInfo.classpathRoot;
        await this._streamExecution(
            javaJdk.java,
            ["-cp", classpath, javaInfo.fullClassName],
            classpath,
            undefined,
            sessionId,
            config
        );
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handlePython(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolvePython(config.tools.pythonPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Python Interpreter", resolved.invalidConfiguredPath);
            return;
        }
        const python = resolved.tool;
        if (!python) {
            this._showMissingToolError("Python Interpreter", [
                "Active VS Code Python Interpreter (python.defaultInterpreterPath)",
                "C:\\Users\\<User>\\AppData\\Local\\Programs\\Python\\Python*\\python.exe",
                "C:\\msys64\\ucrt64\\bin\\python.exe",
                "System PATH"
            ]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: Python (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Interpreter: ${python}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const pythonArgs = ["-u", ...config.args.pythonArgs, filePath];
        await this._streamExecution(python, pythonArgs, dir, undefined, sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleJavaScript(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveNode(config.tools.nodePath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Node.js Runtime", resolved.invalidConfiguredPath);
            return;
        }
        const node = resolved.tool;
        if (!node) {
            this._showMissingToolError("Node.js Runtime (node)", [
                "C:\\Program Files\\nodejs\\node.exe",
                "System PATH (node)"
            ]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: JavaScript (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Runtime: ${node}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const nodeArgs = [...config.args.nodeArgs, filePath];
        await this._streamExecution(node, nodeArgs, dir, path.dirname(node), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleTypeScript(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveTypeScriptRunner(config.tools.typescriptRunnerPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("TypeScript Runner", resolved.invalidConfiguredPath);
            return;
        }
        const runner = resolved.tool;
        if (!runner) {
            this._showMissingToolError("TypeScript Runner (tsx / ts-node)", [
                "smartF5.typescriptRunnerPath setting",
                "System PATH (tsx or ts-node; Smart F5 does not invoke npx)"
            ]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: TypeScript (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Runner: ${runner}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const tsArgs = [...config.args.typescriptArgs, filePath];
        await this._streamExecution(runner, tsArgs, dir, path.dirname(runner), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleGo(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveGo(config.tools.goPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Go Toolchain", resolved.invalidConfiguredPath);
            return;
        }
        const goExe = resolved.tool;
        if (!goExe) {
            this._showMissingToolError("Go Toolchain (go)", [
                "C:\\Program Files\\Go\\bin\\go.exe",
                "System PATH (go)"
            ]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: Go (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Toolchain: ${goExe}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const goArgs = ["run", ...config.args.goArgs, filePath];
        await this._streamExecution(goExe, goArgs, dir, path.dirname(goExe), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {string} base
     * @param {string} ext
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleRust(filePath, dir, base, ext, sessionId, config) {
        const resolved = await this.toolDetector.resolveRustCompiler(config.tools.rustCompilerPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Rust Compiler", resolved.invalidConfiguredPath);
            return;
        }
        const rustc = resolved.tool;
        if (!rustc) {
            this._showMissingToolError("Rust Compiler (rustc)", [
                "%USERPROFILE%\\.cargo\\bin\\rustc.exe",
                "System PATH (rustc)"
            ]);
            return;
        }

        const buildDir = config.buildOutputDir || dir;
        if (config.buildOutputDir) {
            fs.mkdirSync(buildDir, { recursive: true });
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: Rust (${base}${ext})`);
        this.outputChannel.appendLine(`[Smart F5] Compiler: ${rustc}`);
        const exePath = path.join(buildDir, platform.withExecutableExtension(base));
        this.outputChannel.appendLine("[Smart F5] Building...");

        const compilerDir = path.dirname(rustc);
        const compileArgs = [filePath, "-o", exePath, ...config.args.rustCompilerArgs];
        const compileResult = await this.processManager.runBuffered(
            rustc,
            compileArgs,
            { cwd: dir, extraPath: compilerDir, env: config.env, sessionId }
        );

        if (compileResult.stopped || !this.processManager.isCurrentSession(sessionId)) {
            return;
        }

        if (compileResult.code !== 0) {
            this.outputChannel.appendLine("[Smart F5] Build failed.");
            this.outputChannel.appendLine(SEPARATOR);
            this.outputChannel.appendLine(
                compileResult.stderr || compileResult.stdout || "Unknown compilation error."
            );
            this.outputChannel.appendLine(SEPARATOR);
            vscode.window.showErrorMessage("Smart F5: Rust build failed. Check Output Channel.");
            return;
        }

        this.outputChannel.appendLine("[Smart F5] Build successful.");
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        await this._streamExecution(exePath, [], dir, compilerDir, sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleCSharp(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveDotnet(config.tools.dotnetPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError(".NET SDK (dotnet)", resolved.invalidConfiguredPath);
            return;
        }
        const dotnet = resolved.tool;
        if (!dotnet) {
            this._showMissingToolError(".NET 10+ SDK (dotnet)", [
                "C:\\Program Files\\dotnet\\dotnet.exe",
                "System PATH (dotnet)"
            ]);
            return;
        }

        const versionCheck = await this.processManager.runBuffered(
            dotnet,
            ["--version"],
            { cwd: dir, env: config.env, sessionId }
        );
        if (versionCheck.stopped || !this.processManager.isCurrentSession(sessionId)) return;

        const versionText = (versionCheck.stdout || "").trim();
        const major = parseInt(versionText.split(".")[0], 10);
        if (!Number.isNaN(major) && major < 10) {
            const msg = `Smart F5: Single-file C# execution requires .NET 10+ SDK (detected ${versionText}). Older SDKs require a .csproj project.`;
            this.outputChannel.appendLine(msg);
            vscode.window.showErrorMessage(msg);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: C# (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] SDK: ${dotnet}${versionText ? ` (${versionText})` : ""}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const csArgs = ["run", ...config.args.csharpArgs, filePath];
        await this._streamExecution(dotnet, csArgs, dir, path.dirname(dotnet), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handlePhp(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolvePhp(config.tools.phpPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("PHP Runtime", resolved.invalidConfiguredPath);
            return;
        }
        const php = resolved.tool;
        if (!php) {
            this._showMissingToolError("PHP Runtime (php)", ["System PATH (php)"]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: PHP (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Runtime: ${php}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const phpArgs = [...config.args.phpArgs, filePath];
        await this._streamExecution(php, phpArgs, dir, path.dirname(php), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {string} base
     * @param {string} ext
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleKotlin(filePath, dir, base, ext, sessionId, config) {
        const resolvedCompiler = await this.toolDetector.resolveKotlinCompiler(config.tools.kotlinCompilerPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolvedCompiler.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Kotlin Compiler", resolvedCompiler.invalidConfiguredPath);
            return;
        }
        const kotlinc = resolvedCompiler.tool;
        if (!kotlinc) {
            this._showMissingToolError("Kotlin Compiler (kotlinc)", ["System PATH (kotlinc)"]);
            return;
        }

        const resolvedJava = await this.toolDetector.resolveJavaJdk("", config.tools.javaRuntimePath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolvedJava.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Java Runtime", resolvedJava.invalidConfiguredPath);
            return;
        }
        const javaExe = resolvedJava.tool && resolvedJava.tool.java;
        if (!javaExe) {
            this._showMissingToolError("Java Runtime (java, required by Kotlin)", ["JAVA_HOME", "System PATH (java)"]);
            return;
        }

        if (ext === ".kts") {
            this.outputChannel.appendLine(`[Smart F5] Detected: Kotlin Script (${base}${ext})`);
            this.outputChannel.appendLine(`[Smart F5] Runner: ${kotlinc}`);
            this.outputChannel.appendLine("[Smart F5] Running...");
            this.outputChannel.appendLine(SEPARATOR);

            const ktsArgs = ["-script", ...config.args.kotlinCompilerArgs, filePath];
            await this._streamExecution(kotlinc, ktsArgs, dir, path.dirname(kotlinc), sessionId, config);
            return;
        }

        const buildDir = config.buildOutputDir || dir;
        if (config.buildOutputDir) {
            fs.mkdirSync(buildDir, { recursive: true });
        }

        const jarPath = path.join(buildDir, `${base}.jar`);
        this.outputChannel.appendLine(`[Smart F5] Detected: Kotlin (${base}${ext})`);
        this.outputChannel.appendLine(`[Smart F5] Compiler: ${kotlinc}`);
        this.outputChannel.appendLine("[Smart F5] Building...");

        const compileArgs = [filePath, "-include-runtime", "-d", jarPath, ...config.args.kotlinCompilerArgs];
        const compileResult = await this.processManager.runBuffered(
            kotlinc,
            compileArgs,
            { cwd: dir, extraPath: path.dirname(kotlinc), env: config.env, sessionId }
        );

        if (compileResult.stopped || !this.processManager.isCurrentSession(sessionId)) return;

        if (compileResult.code !== 0) {
            this.outputChannel.appendLine("[Smart F5] Build failed.");
            this.outputChannel.appendLine(SEPARATOR);
            this.outputChannel.appendLine(
                compileResult.stderr || compileResult.stdout || "Unknown compilation error."
            );
            this.outputChannel.appendLine(SEPARATOR);
            vscode.window.showErrorMessage("Smart F5: Kotlin build failed. Check Output Channel.");
            return;
        }

        this.outputChannel.appendLine("[Smart F5] Build successful.");
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        await this._streamExecution(javaExe, ["-jar", jarPath], dir, path.dirname(javaExe), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleSwift(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveSwift(config.tools.swiftPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Swift Toolchain", resolved.invalidConfiguredPath);
            return;
        }
        const swift = resolved.tool;
        if (!swift) {
            this._showMissingToolError("Swift Toolchain (swift)", [
                "macOS Xcode / Command Line Tools (/usr/bin/swift)",
                "System PATH (swift)"
            ]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: Swift (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Toolchain: ${swift}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const swiftArgs = [...config.args.swiftArgs, filePath];
        await this._streamExecution(swift, swiftArgs, dir, path.dirname(swift), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleRuby(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveRuby(config.tools.rubyPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Ruby Interpreter", resolved.invalidConfiguredPath);
            return;
        }
        const ruby = resolved.tool;
        if (!ruby) {
            this._showMissingToolError("Ruby Interpreter (ruby)", ["System PATH (ruby)"]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: Ruby (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Interpreter: ${ruby}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const rubyArgs = [...config.args.rubyArgs, filePath];
        await this._streamExecution(ruby, rubyArgs, dir, path.dirname(ruby), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleR(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveRscript(config.tools.rscriptPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("R Runtime (Rscript)", resolved.invalidConfiguredPath);
            return;
        }
        const rscript = resolved.tool;
        if (!rscript) {
            this._showMissingToolError("R Runtime (Rscript)", [
                "C:\\Program Files\\R\\R-*\\bin\\Rscript.exe",
                "System PATH (Rscript)"
            ]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: R (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] Runtime: ${rscript}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const rArgs = [...config.args.rArgs, filePath];
        await this._streamExecution(rscript, rArgs, dir, path.dirname(rscript), sessionId, config);
    }

    /**
     * @param {string} filePath
     * @param {string} dir
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _handleDart(filePath, dir, sessionId, config) {
        const resolved = await this.toolDetector.resolveDart(config.tools.dartPath);
        if (!this.processManager.isCurrentSession(sessionId)) return;
        if (resolved.invalidConfiguredPath) {
            this._showInvalidConfiguredToolError("Dart SDK", resolved.invalidConfiguredPath);
            return;
        }
        const dart = resolved.tool;
        if (!dart) {
            this._showMissingToolError("Dart SDK (dart)", ["System PATH (dart)"]);
            return;
        }

        this.outputChannel.appendLine(`[Smart F5] Detected: Dart (${path.basename(filePath)})`);
        this.outputChannel.appendLine(`[Smart F5] SDK: ${dart}`);
        this.outputChannel.appendLine("[Smart F5] Running...");
        this.outputChannel.appendLine(SEPARATOR);

        const dartArgs = ["run", ...config.args.dartArgs, filePath];
        await this._streamExecution(dart, dartArgs, dir, path.dirname(dart), sessionId, config);
    }

    /**
     * @param {string} command
     * @param {string[]} args
     * @param {string} cwd
     * @param {string | undefined} extraPath
     * @param {number} sessionId
     * @param {ReturnType<ConfigManager["getExecutionConfig"]>} config
     */
    async _streamExecution(command, args, cwd, extraPath, sessionId, config) {
        if (config.runInTerminal && this.terminalRunner) {
            if (!this.processManager.isCurrentSession(sessionId)) {
                return;
            }
            const res = this.terminalRunner.run(command, args, {
                cwd,
                extraPath,
                env: config.env,
                sessionId,
                isCurrentSession: (id) => this.processManager.isCurrentSession(id)
            });
            if (res.started) {
                this.outputChannel.appendLine("[Smart F5] Launched in Integrated Terminal.");
            }
            return;
        }

        await this.processManager.runStreaming(command, args, {
            cwd,
            extraPath,
            env: config.env,
            sessionId,
            onStdout: (text) => this.outputChannel.append(text),
            onStderr: (text) => this.outputChannel.append(text),
            onError: (msg) => {
                this.outputChannel.appendLine(`[Smart F5] Execution error: ${msg}`);
            },
            onClose: (code) => {
                this.outputChannel.appendLine(SEPARATOR);
                this.outputChannel.appendLine(`[Smart F5] Process exited with code ${code}.`);
            }
        });
    }

    /**
     * @param {string} toolLabel
     * @param {string} configuredPath
     */
    _showInvalidConfiguredToolError(toolLabel, configuredPath) {
        const msg = `Smart F5: Configured ${toolLabel} path is invalid or not executable: "${configuredPath}". Update or clear the setting to use automatic detection.`;
        this.outputChannel.appendLine(msg);
        vscode.window.showErrorMessage(`Smart F5: Configured ${toolLabel} path is invalid: ${configuredPath}`);
    }

    /**
     * @param {string} toolName
     * @param {string[]} checkedPaths
     */
    _showMissingToolError(toolName, checkedPaths) {
        const list = checkedPaths.map((p) => `  - ${p}`).join("\n");
        const msg = `Smart F5: ${toolName} not found.\n\nChecked locations:\n${list}\n\nPlease install it or add it to system PATH.`;
        this.outputChannel.appendLine(msg);
        vscode.window.showErrorMessage(`Smart F5: ${toolName} not found.`);
    }
}

module.exports = {
    ExecutionManager
};
