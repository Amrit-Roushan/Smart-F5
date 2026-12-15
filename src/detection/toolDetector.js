const cp = require("child_process");
const fs = require("fs");
const path = require("path");
const platform = require("../utils/platform");
const { buildTerminalCommand } = require("../utils/shellQuote");

const DEFAULT_TIMEOUT_MS = 3000;
const CACHE_TTL_MS = 30_000;

/**
 * Detects programming language from VS Code languageId or file extension.
 * Preserves v1.0.0 mapping behavior.
 * @param {string} languageId
 * @param {string} ext Lowercase extension including leading dot (e.g. ".cpp")
 * @returns {"cpp" | "c" | "java" | "python" | null}
 */
function detectLanguage(languageId, ext) {
    if (
        languageId === "cpp" ||
        languageId === "c" ||
        languageId === "java" ||
        languageId === "python" ||
        languageId === "javascript" ||
        languageId === "typescript" ||
        languageId === "go" ||
        languageId === "rust" ||
        languageId === "csharp" ||
        languageId === "php" ||
        languageId === "kotlin" ||
        languageId === "swift" ||
        languageId === "ruby" ||
        languageId === "r" ||
        languageId === "dart"
    ) {
        return languageId;
    }
    switch ((ext || "").toLowerCase()) {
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
        case ".js":
        case ".mjs":
        case ".cjs":
            return "javascript";
        case ".ts":
        case ".mts":
        case ".cts":
            return "typescript";
        case ".go":
            return "go";
        case ".rs":
            return "rust";
        case ".cs":
            return "csharp";
        case ".php":
            return "php";
        case ".kt":
        case ".kts":
            return "kotlin";
        case ".swift":
            return "swift";
        case ".rb":
            return "ruby";
        case ".r":
            return "r";
        case ".dart":
            return "dart";
        default:
            return null;
    }
}

/**
 * Parses package and public class name from a Java source file to determine classpath root.
 * Preserves v1.0.0 behavior.
 * @param {string} filePath
 * @returns {{ pkg: string | null, mainClass: string, fullClassName: string, classpathRoot: string, dir: string }}
 */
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

/**
 * Asynchronously verifies that an executable exists and exits cleanly with `--version` (or custom flag).
 * Does not block the VS Code Extension Host.
 * @param {string} exePath
 * @param {string[]} [args]
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
function isWorkingExecutableAsync(exePath, args = ["--version"], timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!exePath || !platform.isFileExecutable(exePath)) {
        return Promise.resolve(false);
    }

    let targetFile = exePath;
    let targetArgs = args;
    const execOpts = { timeout: timeoutMs, windowsHide: true };

    if (platform.isWindows() && /\.(cmd|bat)$/i.test(exePath)) {
        let cmdLine;
        try {
            cmdLine = buildTerminalCommand(exePath, args, { shellKind: "cmd" });
        } catch {
            return Promise.resolve(false);
        }
        targetFile = process.env.ComSpec || "cmd.exe";
        targetArgs = ["/d", "/s", "/c", `"${cmdLine}"`];
        execOpts.windowsVerbatimArguments = true;
    }

    return new Promise((resolve) => {
        cp.execFile(
            targetFile,
            targetArgs,
            execOpts,
            (err) => {
                resolve(!err);
            }
        );
    });
}

class ToolDetector {
    /**
     * @param {{
     *   isExecutableWorking?: (exePath: string, args?: string[]) => Promise<boolean>,
     *   findInPath?: (toolName: string) => string[],
     *   getConfiguredPythonPath?: () => string | undefined,
     *   cacheTtlMs?: number
     * }} [deps]
     */
    constructor(deps = {}) {
        this._isWorking = deps.isExecutableWorking || isWorkingExecutableAsync;
        this._findInPath = deps.findInPath || ((tool, opts) => platform.findInPath(tool, process.env, undefined, opts));
        this._getConfiguredPythonPath = deps.getConfiguredPythonPath || (() => undefined);
        this._cacheTtlMs = deps.cacheTtlMs ?? CACHE_TTL_MS;
        /** @type {Map<string, { value: any, expiresAt: number }>} */
        this._cache = new Map();
    }

    clearCache() {
        this._cache.clear();
    }

    /**
     * @template T
     * @param {string} key
     * @param {boolean} forceRefresh
     * @param {() => Promise<T>} loader
     * @returns {Promise<T>}
     */
    async _cached(key, forceRefresh, loader) {
        if (!forceRefresh) {
            const entry = this._cache.get(key);
            if (entry && entry.expiresAt > Date.now()) {
                return entry.value;
            }
        }
        const value = await loader();
        this._cache.set(key, {
            value,
            expiresAt: Date.now() + this._cacheTtlMs
        });
        return value;
    }

    /**
     * Finds a working C++ compiler asynchronously.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingCppCompiler(forceRefresh = false) {
        return this._cached("cpp", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const candidates = [
                search.cpp[0],
                ...this._findInPath("g++"),
                ...search.cpp.slice(1, 3),
                ...this._findInPath("clang++"),
                ...search.cpp.slice(3)
            ].filter(Boolean);

            for (const candidate of candidates) {
                if (platform.isWindows() && candidate.toLowerCase().startsWith("c:\\mingw\\")) {
                    continue;
                }
                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Finds a working C compiler asynchronously.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingCCompiler(forceRefresh = false) {
        return this._cached("c", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const candidates = [
                search.c[0],
                ...this._findInPath("gcc"),
                ...search.c.slice(1, 3),
                ...this._findInPath("clang"),
                ...search.c.slice(3)
            ].filter(Boolean);

            for (const candidate of candidates) {
                if (platform.isWindows() && candidate.toLowerCase().startsWith("c:\\mingw\\")) {
                    continue;
                }
                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Finds a working Java JDK (both `javac` and `java`) asynchronously.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ folder: string, javac: string, java: string } | null>}
     */
    async findWorkingJavaJdk(forceRefresh = false) {
        return this._cached("java", forceRefresh, async () => {
            const javacName = platform.withExecutableExtension("javac");
            const javaName = platform.withExecutableExtension("java");

            if (process.env.JAVA_HOME) {
                const homeJavac = path.join(process.env.JAVA_HOME, "bin", javacName);
                const homeJava = path.join(process.env.JAVA_HOME, "bin", javaName);
                if (
                    (await this._isWorking(homeJavac, ["-version"])) &&
                    (await this._isWorking(homeJava, ["-version"]))
                ) {
                    return { folder: "JAVA_HOME", javac: homeJavac, java: homeJava };
                }
            }

            const search = platform.getToolchainSearchPaths();
            /** @type {{ folder: string, javac: string, java: string }[]} */
            const discovered = [];

            for (const base of search.javaRoots) {
                if (!fs.existsSync(base)) continue;
                try {
                    const entries = fs.readdirSync(base);
                    for (const entry of entries) {
                        const full = path.join(base, entry);
                        const binDir = platform.isMacOS()
                            ? path.join(full, "Contents", "Home", "bin")
                            : path.join(full, "bin");
                        const javac = path.join(binDir, javacName);
                        const java = path.join(binDir, javaName);
                        if (platform.isFileExecutable(javac) && platform.isFileExecutable(java)) {
                            discovered.push({ folder: entry, javac, java });
                        }
                    }
                } catch {
                    // Ignore unreadable directories
                }
            }

            // Preserve JDK 21 preference from v1.0, otherwise prefer newest major version
            discovered.sort((a, b) => {
                const a21 = a.folder.toLowerCase().includes("21") ? 1 : 0;
                const b21 = b.folder.toLowerCase().includes("21") ? 1 : 0;
                if (a21 !== b21) return b21 - a21;
                return b.folder.localeCompare(a.folder, undefined, { numeric: true });
            });

            for (const jdk of discovered) {
                if (
                    (await this._isWorking(jdk.javac, ["-version"])) &&
                    (await this._isWorking(jdk.java, ["-version"]))
                ) {
                    return jdk;
                }
            }

            const pathJavacList = this._findInPath("javac");
            const pathJavaList = this._findInPath("java");
            for (const javac of pathJavacList) {
                if (!(await this._isWorking(javac, ["-version"]))) continue;
                for (const java of pathJavaList) {
                    if (await this._isWorking(java, ["-version"])) {
                        return { folder: "PATH", javac, java };
                    }
                }
            }

            return null;
        });
    }

    /**
     * Finds a verified, working Python interpreter asynchronously.
     * Never returns an unverified fallback string; returns `null` when unavailable.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingPython(forceRefresh = false) {
        return this._cached("python", forceRefresh, async () => {
            const candidates = [];
            const configuredPath = this._getConfiguredPythonPath();
            if (configuredPath) {
                candidates.push(configuredPath);
            }

            const search = platform.getToolchainSearchPaths();
            const pythonBinName = platform.withExecutableExtension("python");

            for (const base of search.pythonRoots) {
                if (!fs.existsSync(base)) continue;
                try {
                    const entries = fs.readdirSync(base);
                    for (const entry of entries) {
                        if (entry.toLowerCase().startsWith("python")) {
                            candidates.push(path.join(base, entry, pythonBinName));
                        }
                    }
                } catch {
                    // Ignore unreadable directories
                }
            }

            candidates.push(...search.pythonDirectBins);

            const pathTools = platform.isWindows()
                ? this._findInPath("python")
                : [...this._findInPath("python3"), ...this._findInPath("python")];

            for (const pathCandidate of pathTools) {
                if (platform.isWindows() && pathCandidate.toLowerCase().includes("windowsapps")) {
                    continue;
                }
                candidates.push(pathCandidate);
            }

            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }

            return null;
        });
    }

    /**
     * Resolves C compiler, validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolveCCompiler(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["--version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingCCompiler(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Resolves C++ compiler, validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolveCppCompiler(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["--version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingCppCompiler(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Resolves Java JDK (`javac` & `java`), validating configured paths if provided,
     * or falling back to auto-detection for any empty setting.
     * @param {string} [configuredJavacPath]
     * @param {string} [configuredJavaPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: { folder: string, javac: string, java: string } | null, invalidConfiguredPath: string | null }>}
     */
    async resolveJavaJdk(configuredJavacPath = "", configuredJavaPath = "", forceRefresh = false) {
        if (!configuredJavacPath && !configuredJavaPath) {
            return { tool: await this.findWorkingJavaJdk(forceRefresh), invalidConfiguredPath: null };
        }

        let javac = configuredJavacPath;
        let java = configuredJavaPath;

        if (javac && !(await this._isWorking(javac, ["-version"]))) {
            return { tool: null, invalidConfiguredPath: javac };
        }
        if (java && !(await this._isWorking(java, ["-version"]))) {
            return { tool: null, invalidConfiguredPath: java };
        }

        if (!javac || !java) {
            const auto = await this.findWorkingJavaJdk(forceRefresh);
            if (!javac) javac = auto ? auto.javac : "";
            if (!java) java = auto ? auto.java : "";
        }

        if (!javac || !java) {
            return { tool: null, invalidConfiguredPath: null };
        }
        return { tool: { folder: "configured", javac, java }, invalidConfiguredPath: null };
    }

    /**
     * Resolves Python interpreter, validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolvePython(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["--version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingPython(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Finds a working Node.js runtime asynchronously.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingNode(forceRefresh = false) {
        return this._cached("node", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const candidates = [
                ...this._findInPath("node"),
                ...(search.node || [])
            ];

            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Finds an explicitly installed TypeScript runner (`tsx` or `ts-node`) asynchronously.
     * Never downloads packages or invokes `npx`.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingTypeScriptRunner(forceRefresh = false) {
        return this._cached("typescript", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const candidates = [
                ...this._findInPath("tsx", { includeBatchShims: true }),
                ...this._findInPath("ts-node", { includeBatchShims: true }),
                ...(search.typescriptRunners || [])
            ];

            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Finds a working Go toolchain executable asynchronously.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingGo(forceRefresh = false) {
        return this._cached("go", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const candidates = [
                ...this._findInPath("go"),
                ...(search.go || [])
            ];

            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, ["version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Finds a working Rust compiler (`rustc`) asynchronously.
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<string | null>}
     */
    async findWorkingRustCompiler(forceRefresh = false) {
        return this._cached("rust", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const candidates = [
                ...this._findInPath("rustc"),
                ...(search.rust || [])
            ];

            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Resolves Node.js runtime, validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolveNode(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["--version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingNode(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Resolves TypeScript runner, validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolveTypeScriptRunner(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["--version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingTypeScriptRunner(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Resolves Go toolchain, validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolveGo(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingGo(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Resolves Rust compiler (`rustc`), validating a configured path if provided,
     * or falling back to auto-detection when empty.
     * @param {string} [configuredPath]
     * @param {boolean} [forceRefresh=false]
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async resolveRustCompiler(configuredPath = "", forceRefresh = false) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, ["--version"]);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await this.findWorkingRustCompiler(forceRefresh), invalidConfiguredPath: null };
    }

    /**
     * Generic helper to find the first working executable from PATH + candidate paths.
     * @param {string} cacheKey
     * @param {string} toolName
     * @param {string[]} extraCandidates
     * @param {string[]} versionArgs
     * @param {boolean} forceRefresh
     * @param {{ includeBatchShims?: boolean }} [pathOpts]
     * @returns {Promise<string | null>}
     */
    async _findTool(cacheKey, toolName, extraCandidates, versionArgs, forceRefresh, pathOpts) {
        return this._cached(cacheKey, forceRefresh, async () => {
            const candidates = [
                ...this._findInPath(toolName, pathOpts),
                ...extraCandidates
            ];
            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, versionArgs)) {
                    return candidate;
                }
            }
            return null;
        });
    }

    /**
     * Generic helper to validate a configured executable path or fall back to auto-detection.
     * @param {string} configuredPath
     * @param {string[]} versionArgs
     * @param {() => Promise<string | null>} autoDetectFn
     * @returns {Promise<{ tool: string | null, invalidConfiguredPath: string | null }>}
     */
    async _resolveTool(configuredPath, versionArgs, autoDetectFn) {
        if (configuredPath) {
            const ok = await this._isWorking(configuredPath, versionArgs);
            return ok
                ? { tool: configuredPath, invalidConfiguredPath: null }
                : { tool: null, invalidConfiguredPath: configuredPath };
        }
        return { tool: await autoDetectFn(), invalidConfiguredPath: null };
    }

    async findWorkingDotnet(forceRefresh = false) {
        const search = platform.getToolchainSearchPaths();
        return this._findTool("dotnet", "dotnet", search.dotnet || [], ["--version"], forceRefresh);
    }

    async resolveDotnet(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["--version"], () => this.findWorkingDotnet(forceRefresh));
    }

    async findWorkingPhp(forceRefresh = false) {
        const search = platform.getToolchainSearchPaths();
        return this._findTool("php", "php", search.php || [], ["--version"], forceRefresh);
    }

    async resolvePhp(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["--version"], () => this.findWorkingPhp(forceRefresh));
    }

    async findWorkingKotlinCompiler(forceRefresh = false) {
        const search = platform.getToolchainSearchPaths();
        return this._findTool(
            "kotlinc",
            "kotlinc",
            search.kotlinc || [],
            ["-version"],
            forceRefresh,
            { includeBatchShims: true }
        );
    }

    async resolveKotlinCompiler(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["-version"], () => this.findWorkingKotlinCompiler(forceRefresh));
    }

    async findWorkingSwift(forceRefresh = false) {
        const search = platform.getToolchainSearchPaths();
        return this._findTool("swift", "swift", search.swift || [], ["--version"], forceRefresh);
    }

    async resolveSwift(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["--version"], () => this.findWorkingSwift(forceRefresh));
    }

    async findWorkingRuby(forceRefresh = false) {
        const search = platform.getToolchainSearchPaths();
        return this._findTool("ruby", "ruby", search.ruby || [], ["--version"], forceRefresh);
    }

    async resolveRuby(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["--version"], () => this.findWorkingRuby(forceRefresh));
    }

    async findWorkingRscript(forceRefresh = false) {
        return this._cached("rscript", forceRefresh, async () => {
            const search = platform.getToolchainSearchPaths();
            const rExeName = platform.withExecutableExtension("Rscript");
            const extra = [];

            for (const root of search.rRoots || []) {
                if (!fs.existsSync(root)) continue;
                try {
                    const entries = fs.readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
                    for (const entry of entries) {
                        extra.push(path.join(root, entry, "bin", rExeName));
                        extra.push(path.join(root, entry, "bin", "x64", rExeName));
                        extra.push(path.join(root, entry, "Resources", "bin", rExeName));
                    }
                } catch {
                    // Ignore unreadable directories
                }
            }

            const candidates = [...this._findInPath("Rscript"), ...extra];
            const seen = new Set();
            for (const candidate of candidates) {
                if (!candidate) continue;
                const key = platform.isWindows() ? candidate.toLowerCase() : candidate;
                if (seen.has(key)) continue;
                seen.add(key);

                if (await this._isWorking(candidate, ["--version"])) {
                    return candidate;
                }
            }
            return null;
        });
    }

    async resolveRscript(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["--version"], () => this.findWorkingRscript(forceRefresh));
    }

    async findWorkingDart(forceRefresh = false) {
        const search = platform.getToolchainSearchPaths();
        return this._findTool("dart", "dart", search.dart || [], ["--version"], forceRefresh);
    }

    async resolveDart(configuredPath = "", forceRefresh = false) {
        return this._resolveTool(configuredPath, ["--version"], () => this.findWorkingDart(forceRefresh));
    }

    /**
     * Detects all supported toolchains concurrently.
     */
    async detectAllTools(forceRefresh = true) {
        const [
            gcc,
            gpp,
            javaJdk,
            python,
            node,
            tsRunner,
            go,
            rustc,
            dotnet,
            php,
            kotlinc,
            swift,
            ruby,
            rscript,
            dart
        ] = await Promise.all([
            this.findWorkingCCompiler(forceRefresh),
            this.findWorkingCppCompiler(forceRefresh),
            this.findWorkingJavaJdk(forceRefresh),
            this.findWorkingPython(forceRefresh),
            this.findWorkingNode(forceRefresh),
            this.findWorkingTypeScriptRunner(forceRefresh),
            this.findWorkingGo(forceRefresh),
            this.findWorkingRustCompiler(forceRefresh),
            this.findWorkingDotnet(forceRefresh),
            this.findWorkingPhp(forceRefresh),
            this.findWorkingKotlinCompiler(forceRefresh),
            this.findWorkingSwift(forceRefresh),
            this.findWorkingRuby(forceRefresh),
            this.findWorkingRscript(forceRefresh),
            this.findWorkingDart(forceRefresh)
        ]);
        return {
            gcc,
            gpp,
            javaJdk,
            python,
            node,
            tsRunner,
            go,
            rustc,
            dotnet,
            php,
            kotlinc,
            swift,
            ruby,
            rscript,
            dart
        };
    }
}

module.exports = {
    ToolDetector,
    detectLanguage,
    parseJavaFile,
    isWorkingExecutableAsync
};
