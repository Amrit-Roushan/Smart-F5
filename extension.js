const vscode = require("vscode");
const cp = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

// Global references
let outputChannel = null;
let activeChildProcess = null;

/**
 * Activates the Smart F5 extension.
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    outputChannel = vscode.window.createOutputChannel("Smart F5");
    context.subscriptions.push(outputChannel);

    // Command: smart-f5.run
    context.subscriptions.push(
        vscode.commands.registerCommand("smart-f5.run", async () => {
            await executeSmartF5();
        })
    );

    // Command: smart-f5.stop
    context.subscriptions.push(
        vscode.commands.registerCommand("smart-f5.stop", async () => {
            stopActiveProcess();
        })
    );

    // Command: smart-f5.detectTools
    context.subscriptions.push(
        vscode.commands.registerCommand("smart-f5.detectTools", async () => {
            handleDetectTools();
        })
    );
}

/**
 * Main execution dispatcher.
 */
async function executeSmartF5() {
    // If a previous process is still executing, terminate it cleanly
    stopActiveProcess();

    const editor = vscode.window.activeTextEditor;
    if (!editor || !editor.document || editor.document.isUntitled) {
        vscode.window.showErrorMessage("Smart F5: No active source file open.");
        return;
    }

    const config = vscode.workspace.getConfiguration("smartF5");
    if (config.get("saveBeforeRun", true) && editor.document.isDirty) {
        await editor.document.save();
    }

    const filePath = editor.document.fileName;
    const ext = path.extname(filePath).toLowerCase();
    const dir = path.dirname(filePath);
    const base = path.basename(filePath, ext);
    const lang = detectLanguage(editor.document.languageId, ext);

    if (!lang) {
        vscode.window.showWarningMessage(
            `Smart F5: Unsupported file type "${ext}". Supported: C, C++, Java, Python.`
        );
        return;
    }

    outputChannel.clear();
    outputChannel.show(true);

    switch (lang) {
        case "cpp":
            await handleCpp(filePath, dir, base, ext);
            break;
        case "c":
            await handleC(filePath, dir, base, ext);
            break;
        case "java":
            await handleJava(filePath, dir, base);
            break;
        case "python":
            await handlePython(filePath, dir, base);
            break;
    }
}

/**
 * Detects programming language.
 */
function detectLanguage(languageId, ext) {
    if (["cpp", "c", "java", "python"].includes(languageId)) {
        return languageId;
    }
    switch (ext) {
        case ".cpp":
        case ".cc":
        case ".cxx":
        case ".hpp":
        case ".h":
            return "cpp";
        case ".c":
            return "c";
        case ".java":
            return "java";
        case ".py":
            return "python";
        default:
            return null;
    }
}

// ============================================================================
// C++ Execution Flow
// ============================================================================
async function handleCpp(filePath, dir, base, ext) {
    outputChannel.appendLine(`[Smart F5] Detected: C++ (${base}${ext})`);

    const compiler = findWorkingCppCompiler();
    if (!compiler) {
        showMissingToolError("C++ Compiler (g++ / clang++)", [
            "C:\\msys64\\ucrt64\\bin\\g++.exe",
            "C:\\MinGW\\bin\\g++.exe",
            "System PATH (where.exe g++)"
        ]);
        return;
    }

    outputChannel.appendLine(`[Smart F5] Compiler: ${compiler}`);
    const exePath = path.join(dir, `${base}.exe`);
    outputChannel.appendLine(`[Smart F5] Building...`);

    const compilerDir = path.dirname(compiler);
    const compileResult = await spawnProcess(
        compiler,
        ["-g", filePath, "-o", exePath],
        dir,
        compilerDir
    );

    if (compileResult.code !== 0) {
        outputChannel.appendLine(`[Smart F5] Build failed.`);
        outputChannel.appendLine("----------------------------------------");
        outputChannel.appendLine(compileResult.stderr || compileResult.stdout || "Unknown compilation error.");
        outputChannel.appendLine("----------------------------------------");
        vscode.window.showErrorMessage("Smart F5: Build failed. Check Output Channel.");
        return;
    }

    outputChannel.appendLine(`[Smart F5] Build successful.`);
    outputChannel.appendLine(`[Smart F5] Running...`);
    outputChannel.appendLine("----------------------------------------");

    await streamProcess(exePath, [], dir, compilerDir);
}

// ============================================================================
// C Execution Flow
// ============================================================================
async function handleC(filePath, dir, base, ext) {
    outputChannel.appendLine(`[Smart F5] Detected: C (${base}${ext})`);

    const compiler = findWorkingCCompiler();
    if (!compiler) {
        showMissingToolError("C Compiler (gcc / clang)", [
            "C:\\msys64\\ucrt64\\bin\\gcc.exe",
            "C:\\MinGW\\bin\\gcc.exe",
            "System PATH (where.exe gcc)"
        ]);
        return;
    }

    outputChannel.appendLine(`[Smart F5] Compiler: ${compiler}`);
    const exePath = path.join(dir, `${base}.exe`);
    outputChannel.appendLine(`[Smart F5] Building...`);

    const compilerDir = path.dirname(compiler);
    const compileResult = await spawnProcess(
        compiler,
        ["-g", filePath, "-o", exePath],
        dir,
        compilerDir
    );

    if (compileResult.code !== 0) {
        outputChannel.appendLine(`[Smart F5] Build failed.`);
        outputChannel.appendLine("----------------------------------------");
        outputChannel.appendLine(compileResult.stderr || compileResult.stdout || "Unknown compilation error.");
        outputChannel.appendLine("----------------------------------------");
        vscode.window.showErrorMessage("Smart F5: Build failed. Check Output Channel.");
        return;
    }

    outputChannel.appendLine(`[Smart F5] Build successful.`);
    outputChannel.appendLine(`[Smart F5] Running...`);
    outputChannel.appendLine("----------------------------------------");

    await streamProcess(exePath, [], dir, compilerDir);
}

// ============================================================================
// Java Execution Flow
// ============================================================================
async function handleJava(filePath, dir, base) {
    const javaJdk = findWorkingJavaJdk();
    if (!javaJdk || !javaJdk.javac || !javaJdk.java) {
        showMissingToolError("Java Development Kit (javac & java)", [
            "C:\\Program Files\\Eclipse Adoptium\\jdk*\\bin",
            "C:\\Program Files\\Java\\jdk*\\bin",
            "JAVA_HOME environment variable",
            "System PATH (where.exe javac)"
        ]);
        return;
    }

    const javaInfo = parseJavaFile(filePath);
    outputChannel.appendLine(`[Smart F5] Detected: Java (${javaInfo.mainClass}.java)`);
    outputChannel.appendLine(`[Smart F5] Compiler: ${javaJdk.javac}`);
    outputChannel.appendLine(`[Smart F5] Building...`);

    const compileResult = await spawnProcess(javaJdk.javac, ["-g", filePath], dir);

    if (compileResult.code !== 0) {
        outputChannel.appendLine(`[Smart F5] Build failed.`);
        outputChannel.appendLine("----------------------------------------");
        outputChannel.appendLine(compileResult.stderr || compileResult.stdout || "Unknown compilation error.");
        outputChannel.appendLine("----------------------------------------");
        vscode.window.showErrorMessage("Smart F5: Java build failed. Check Output Channel.");
        return;
    }

    outputChannel.appendLine(`[Smart F5] Build successful.`);
    outputChannel.appendLine(`[Smart F5] Running...`);
    outputChannel.appendLine("----------------------------------------");

    await streamProcess(
        javaJdk.java,
        ["-cp", javaInfo.classpathRoot, javaInfo.fullClassName],
        javaInfo.classpathRoot
    );
}

// ============================================================================
// Python Execution Flow
// ============================================================================
async function handlePython(filePath, dir, base) {
    const python = findWorkingPython();
    if (!python) {
        showMissingToolError("Python Interpreter", [
            "Active VS Code Python Interpreter",
            "C:\\Users\\<User>\\AppData\\Local\\Programs\\Python\\Python*\\python.exe",
            "C:\\msys64\\ucrt64\\bin\\python.exe",
            "System PATH (where.exe python)"
        ]);
        return;
    }

    outputChannel.appendLine(`[Smart F5] Detected: Python (${path.basename(filePath)})`);
    outputChannel.appendLine(`[Smart F5] Interpreter: ${python}`);
    outputChannel.appendLine(`[Smart F5] Running...`);
    outputChannel.appendLine("----------------------------------------");

    await streamProcess(python, ["-u", filePath], dir);
}

// ============================================================================
// Process Execution & Streaming
// ============================================================================

function streamProcess(command, args, cwd, extraPath) {
    return new Promise((resolve) => {
        const env = { ...process.env };
        if (extraPath) {
            env.PATH = extraPath + ";" + (process.env.PATH || "");
        }

        const proc = cp.spawn(command, args, { cwd, env, shell: false });
        activeChildProcess = proc;

        proc.stdout.on("data", (d) => {
            outputChannel.append(d.toString());
        });

        proc.stderr.on("data", (d) => {
            outputChannel.append(d.toString());
        });

        proc.on("error", (err) => {
            outputChannel.appendLine(`[Smart F5] Execution error: ${err.message}`);
            activeChildProcess = null;
            resolve();
        });

        proc.on("close", (code) => {
            outputChannel.appendLine("----------------------------------------");
            outputChannel.appendLine(`[Smart F5] Process exited with code ${code ?? 0}.`);
            activeChildProcess = null;
            resolve();
        });
    });
}

function spawnProcess(command, args, cwd, extraPath) {
    return new Promise((resolve) => {
        const env = { ...process.env };
        if (extraPath) {
            env.PATH = extraPath + ";" + (process.env.PATH || "");
        }
        const proc = cp.spawn(command, args, { cwd, env, shell: false });
        let stdout = "";
        let stderr = "";

        proc.stdout.on("data", (d) => { stdout += d.toString(); });
        proc.stderr.on("data", (d) => { stderr += d.toString(); });

        proc.on("error", (err) => {
            resolve({ code: 1, stdout, stderr: err.message });
        });

        proc.on("close", (code) => {
            resolve({ code: code ?? 0, stdout, stderr });
        });
    });
}

function stopActiveProcess() {
    if (activeChildProcess) {
        try {
            activeChildProcess.kill("SIGTERM");
            activeChildProcess.kill("SIGKILL");
        } catch {}
        activeChildProcess = null;
        outputChannel.appendLine(`[Smart F5] Process stopped.`);
    }
}

// ============================================================================
// Tool Discovery
// ============================================================================

function getWherePaths(tool) {
    try {
        const out = cp.execSync(`where.exe ${tool}`, {
            encoding: "utf8",
            stdio: ["pipe", "pipe", "ignore"]
        });
        return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } catch {
        return [];
    }
}

function isWorkingExecutable(exePath) {
    if (!exePath || !fs.existsSync(exePath)) return false;
    try {
        const res = cp.spawnSync(exePath, ["--version"], { timeout: 3000 });
        return res.status === 0;
    } catch {
        return false;
    }
}

function findWorkingCppCompiler() {
    const candidates = [
        "C:\\msys64\\ucrt64\\bin\\g++.exe",
        ...getWherePaths("g++"),
        "C:\\msys64\\mingw64\\bin\\g++.exe",
        "C:\\mingw64\\bin\\g++.exe",
        ...getWherePaths("clang++"),
        "C:\\Program Files\\LLVM\\bin\\clang++.exe"
    ];

    for (const p of candidates) {
        if (p.toLowerCase().startsWith("c:\\mingw\\")) continue;
        if (isWorkingExecutable(p)) {
            return p;
        }
    }
    return null;
}

function findWorkingCCompiler() {
    const candidates = [
        "C:\\msys64\\ucrt64\\bin\\gcc.exe",
        ...getWherePaths("gcc"),
        "C:\\msys64\\mingw64\\bin\\gcc.exe",
        "C:\\mingw64\\bin\\gcc.exe",
        ...getWherePaths("clang"),
        "C:\\Program Files\\LLVM\\bin\\clang.exe"
    ];

    for (const p of candidates) {
        if (p.toLowerCase().startsWith("c:\\mingw\\")) continue;
        if (isWorkingExecutable(p)) {
            return p;
        }
    }
    return null;
}

function findWorkingJavaJdk() {
    const searchDirs = [
        "C:\\Program Files\\Eclipse Adoptium",
        "C:\\Program Files\\Java",
        "C:\\Program Files\\Microsoft",
        "C:\\Program Files\\Amazon Corretto",
        "C:\\Program Files\\Zulu"
    ];

    if (process.env.JAVA_HOME) {
        const homeJavac = path.join(process.env.JAVA_HOME, "bin", "javac.exe");
        const homeJava = path.join(process.env.JAVA_HOME, "bin", "java.exe");
        if (fs.existsSync(homeJavac) && fs.existsSync(homeJava)) {
            return { folder: "JAVA_HOME", javac: homeJavac, java: homeJava };
        }
    }

    const allJdks = [];
    for (const base of searchDirs) {
        if (fs.existsSync(base)) {
            try {
                const entries = fs.readdirSync(base);
                for (const entry of entries) {
                    const full = path.join(base, entry);
                    const javac = path.join(full, "bin", "javac.exe");
                    const java = path.join(full, "bin", "java.exe");
                    if (fs.existsSync(javac) && fs.existsSync(java)) {
                        allJdks.push({ folder: entry, javac, java });
                    }
                }
            } catch {}
        }
    }

    const jdk21 = allJdks.find((j) => j.folder.toLowerCase().includes("21"));
    if (jdk21) return jdk21;
    if (allJdks.length > 0) return allJdks[0];

    const whereJavac = getWherePaths("javac").find((p) => fs.existsSync(p));
    const whereJava = getWherePaths("java").find((p) => fs.existsSync(p));
    if (whereJavac && whereJava) {
        return { folder: "PATH", javac: whereJavac, java: whereJava };
    }

    return null;
}

function findWorkingPython() {
    const pythonConfig = vscode.workspace.getConfiguration("python");
    const configuredPath = pythonConfig.get("defaultInterpreterPath");
    if (configuredPath && isWorkingExecutable(configuredPath)) {
        return configuredPath;
    }

    const userHome = os.homedir();
    const candidateDirs = [
        path.join(userHome, "AppData", "Local", "Programs", "Python"),
        "C:\\Program Files\\Python",
        "C:\\Program Files (x86)\\Python",
        "C:\\Python",
        "C:\\msys64\\ucrt64\\bin",
        "C:\\msys64\\mingw64\\bin"
    ];

    const found = [];
    for (const base of candidateDirs) {
        if (fs.existsSync(base)) {
            try {
                if (base.endsWith(".exe") && isWorkingExecutable(base)) {
                    found.push(base);
                } else {
                    const entries = fs.readdirSync(base);
                    for (const entry of entries) {
                        const full = path.join(base, entry);
                        if (entry.toLowerCase().startsWith("python3") || entry.toLowerCase().startsWith("python")) {
                            const exe = path.join(full, "python.exe");
                            if (isWorkingExecutable(exe)) found.push(exe);
                        }
                    }
                }
            } catch {}
        }
    }

    const whereList = getWherePaths("python");
    for (const w of whereList) {
        if (!w.toLowerCase().includes("windowsapps") && isWorkingExecutable(w)) {
            found.push(w);
        }
    }

    const unique = [...new Set(found)];
    return unique[0] || whereList[0] || "python";
}

// ============================================================================
// Helper Functions
// ============================================================================

function parseJavaFile(filePath) {
    let content = "";
    try {
        content = fs.readFileSync(filePath, "utf8");
    } catch {
        content = "";
    }

    const ext = path.extname(filePath);
    const baseName = path.basename(filePath, ext);
    let pkg = null;
    let mainClass = baseName;

    const pkgMatch = content.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
    if (pkgMatch) {
        pkg = pkgMatch[1].trim();
    }

    const classMatch = content.match(/public\s+(?:final\s+|abstract\s+)*class\s+([a-zA-Z0-9_]+)/);
    if (classMatch) {
        mainClass = classMatch[1].trim();
    }

    const dir = path.dirname(filePath);
    let classpathRoot = dir;
    let fullClassName = mainClass;

    if (pkg) {
        fullClassName = `${pkg}.${mainClass}`;
        const parts = pkg.split(".");
        let cur = dir;
        let matched = true;
        for (let i = parts.length - 1; i >= 0; i--) {
            if (path.basename(cur) === parts[i]) {
                cur = path.dirname(cur);
            } else {
                matched = false;
                break;
            }
        }
        if (matched) {
            classpathRoot = cur;
        }
    }

    return { pkg, mainClass, fullClassName, classpathRoot, dir };
}

function showMissingToolError(toolName, checkedPaths) {
    const list = checkedPaths.map((p) => `  - ${p}`).join("\n");
    const msg = `Smart F5: ${toolName} not found.\n\nChecked locations:\n${list}\n\nPlease install it or add it to system PATH.`;
    outputChannel.appendLine(msg);
    vscode.window.showErrorMessage(`Smart F5: ${toolName} not found.`);
}

function handleDetectTools() {
    const gpp = findWorkingCppCompiler();
    const gcc = findWorkingCCompiler();
    const javaJdk = findWorkingJavaJdk();
    const python = findWorkingPython();

    const report = [
        "========================================",
        "          Smart F5 Tool Detector        ",
        "========================================",
        `C Compiler (gcc)    : ${gcc || "NOT FOUND"}`,
        `C++ Compiler (g++)  : ${gpp || "NOT FOUND"}`,
        `Java JDK (javac)    : ${javaJdk ? javaJdk.javac : "NOT FOUND"}`,
        `Java Runtime (java) : ${javaJdk ? javaJdk.java : "NOT FOUND"}`,
        `Python Interpreter  : ${python || "NOT FOUND"}`,
        "========================================"
    ].join("\n");

    outputChannel.clear();
    outputChannel.appendLine(report);
    outputChannel.show(true);

    vscode.window.showInformationMessage("Smart F5: Tool detection complete. See Output Channel.");
}

function deactivate() {
    stopActiveProcess();
}

module.exports = {
    activate,
    deactivate
};