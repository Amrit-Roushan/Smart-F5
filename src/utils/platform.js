const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Returns the current Node.js platform identifier.
 * @param {string} [platformOverride]
 * @returns {string}
 */
function getPlatform(platformOverride) {
    return platformOverride || process.platform;
}

/**
 * @param {string} [platformOverride]
 * @returns {boolean}
 */
function isWindows(platformOverride) {
    return getPlatform(platformOverride) === "win32";
}

/**
 * @param {string} [platformOverride]
 * @returns {boolean}
 */
function isMacOS(platformOverride) {
    return getPlatform(platformOverride) === "darwin";
}

/**
 * @param {string} [platformOverride]
 * @returns {boolean}
 */
function isLinux(platformOverride) {
    return getPlatform(platformOverride) === "linux";
}

/**
 * Returns the platform executable extension (".exe" on Windows, "" on POSIX).
 * @param {string} [platformOverride]
 * @returns {string}
 */
function getExecutableExtension(platformOverride) {
    return isWindows(platformOverride) ? ".exe" : "";
}

/**
 * Appends the platform executable extension if not already present.
 * @param {string} name
 * @param {string} [platformOverride]
 * @returns {string}
 */
function withExecutableExtension(name, platformOverride) {
    const ext = getExecutableExtension(platformOverride);
    if (!ext) return name;
    return name.toLowerCase().endsWith(ext) ? name : `${name}${ext}`;
}

/**
 * Normalizes a file or executable path for the current platform.
 * @param {string} targetPath
 * @returns {string}
 */
function normalizePath(targetPath) {
    return path.normalize(targetPath);
}

/**
 * Returns the PATH delimiter for the given platform.
 * @param {string} [platformOverride]
 * @returns {string}
 */
function getPathDelimiter(platformOverride) {
    if (!platformOverride) return path.delimiter;
    return isWindows(platformOverride) ? ";" : ":";
}

/**
 * Reads the PATH variable from an environment object, handling Windows case-insensitivity.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function getPathEnvValue(env = process.env) {
    if (env.PATH !== undefined) return env.PATH;
    const key = Object.keys(env).find((k) => k.toLowerCase() === "path");
    return key ? env[key] || "" : "";
}

/**
 * Returns a new environment object with `extraPath` prepended to PATH.
 * @param {NodeJS.ProcessEnv} baseEnv
 * @param {string} extraPath
 * @param {string} [platformOverride]
 * @returns {NodeJS.ProcessEnv}
 */
function prependToPath(baseEnv, extraPath, platformOverride) {
    const env = { ...baseEnv };
    if (!extraPath) return env;

    const delimiter = getPathDelimiter(platformOverride);
    const currentPath = getPathEnvValue(env);
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    env[pathKey] = currentPath ? `${extraPath}${delimiter}${currentPath}` : extraPath;
    return env;
}

/**
 * Splits PATH into non-empty directory entries.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platformOverride]
 * @returns {string[]}
 */
function getPathEntries(env = process.env, platformOverride) {
    const raw = getPathEnvValue(env);
    const delimiter = getPathDelimiter(platformOverride);
    return raw
        .split(delimiter)
        .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
        .filter(Boolean);
}

/**
 * Checks whether a path exists and is a regular file (and executable on POSIX).
 * @param {string} filePath
 * @param {string} [platformOverride]
 * @returns {boolean}
 */
function isFileExecutable(filePath, platformOverride) {
    if (!filePath) return false;
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) return false;
        if (!isWindows(platformOverride)) {
            fs.accessSync(filePath, fs.constants.X_OK);
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Finds all matching executables for `toolName` across PATH entries without spawning a shell.
 * @param {string} toolName
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platformOverride]
 * @param {{ includeBatchShims?: boolean }} [options]
 * @returns {string[]}
 */
function findInPath(toolName, env = process.env, platformOverride, options = {}) {
    const entries = getPathEntries(env, platformOverride);
    const results = [];
    const seen = new Set();

    let candidateNames;
    if (isWindows(platformOverride)) {
        const lower = toolName.toLowerCase();
        const hasExt = lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat");
        if (hasExt) {
            candidateNames = [toolName];
        } else if (options.includeBatchShims) {
            candidateNames = [`${toolName}.exe`, `${toolName}.cmd`, `${toolName}.bat`, toolName];
        } else {
            candidateNames = [withExecutableExtension(toolName, platformOverride), toolName];
        }
    } else {
        candidateNames = [toolName];
    }

    for (const dir of entries) {
        for (const name of candidateNames) {
            const fullPath = path.join(dir, name);
            const key = isWindows(platformOverride) ? fullPath.toLowerCase() : fullPath;
            if (seen.has(key)) continue;
            if (isFileExecutable(fullPath, platformOverride)) {
                seen.add(key);
                results.push(fullPath);
            }
        }
    }

    return results;
}

/**
 * Returns platform-specific candidate installation directories for toolchains.
 * Isolated here so shared logic remains free of hardcoded OS paths.
 * @param {string} [platformOverride]
 * @returns {{
 *   cpp: string[],
 *   c: string[],
 *   javaRoots: string[],
 *   pythonRoots: string[],
 *   pythonDirectBins: string[]
 * }}
 */
function getToolchainSearchPaths(platformOverride) {
    const userHome = os.homedir();
    if (isWindows(platformOverride)) {
        const localAppData = process.env.LOCALAPPDATA || path.join(userHome, "AppData", "Local");
        const appData = process.env.APPDATA || path.join(userHome, "AppData", "Roaming");
        return {
            cpp: [
                "C:\\msys64\\ucrt64\\bin\\g++.exe",
                "C:\\msys64\\mingw64\\bin\\g++.exe",
                "C:\\mingw64\\bin\\g++.exe",
                "C:\\Program Files\\LLVM\\bin\\clang++.exe"
            ],
            c: [
                "C:\\msys64\\ucrt64\\bin\\gcc.exe",
                "C:\\msys64\\mingw64\\bin\\gcc.exe",
                "C:\\mingw64\\bin\\gcc.exe",
                "C:\\Program Files\\LLVM\\bin\\clang.exe"
            ],
            javaRoots: [
                "C:\\Program Files\\Eclipse Adoptium",
                "C:\\Program Files\\Java",
                "C:\\Program Files\\Microsoft",
                "C:\\Program Files\\Amazon Corretto",
                "C:\\Program Files\\Zulu"
            ],
            pythonRoots: [
                path.join(localAppData, "Programs", "Python"),
                "C:\\Program Files\\Python",
                "C:\\Program Files (x86)\\Python",
                "C:\\Python"
            ],
            pythonDirectBins: [
                "C:\\msys64\\ucrt64\\bin\\python.exe",
                "C:\\msys64\\mingw64\\bin\\python.exe"
            ],
            node: [
                "C:\\Program Files\\nodejs\\node.exe",
                "C:\\Program Files (x86)\\nodejs\\node.exe"
            ],
            typescriptRunners: [
                path.join(appData, "npm", "tsx.cmd"),
                path.join(appData, "npm", "ts-node.cmd")
            ],
            go: [
                "C:\\Program Files\\Go\\bin\\go.exe",
                "C:\\Go\\bin\\go.exe"
            ],
            rust: [
                path.join(userHome, ".cargo", "bin", "rustc.exe")
            ],
            dotnet: [
                "C:\\Program Files\\dotnet\\dotnet.exe"
            ],
            php: [
                "C:\\php\\php.exe",
                "C:\\tools\\php\\php.exe"
            ],
            kotlinc: [
                "C:\\kotlinc\\bin\\kotlinc.bat",
                "C:\\Program Files\\kotlinc\\bin\\kotlinc.bat"
            ],
            swift: [
                path.join(localAppData, "Programs", "Swift", "Toolchains", "usr", "bin", "swift.exe")
            ],
            ruby: [
                "C:\\Ruby33-x64\\bin\\ruby.exe",
                "C:\\Ruby32-x64\\bin\\ruby.exe",
                "C:\\Ruby31-x64\\bin\\ruby.exe"
            ],
            rRoots: [
                "C:\\Program Files\\R"
            ],
            dart: [
                "C:\\tools\\dart-sdk\\bin\\dart.exe",
                path.join(localAppData, "Pub", "Cache", "bin", "dart.exe")
            ]
        };
    }

    if (isMacOS(platformOverride)) {
        return {
            cpp: ["/usr/bin/clang++", "/opt/homebrew/bin/g++", "/usr/local/bin/g++"],
            c: ["/usr/bin/clang", "/opt/homebrew/bin/gcc", "/usr/local/bin/gcc"],
            javaRoots: ["/Library/Java/JavaVirtualMachines"],
            pythonRoots: [],
            pythonDirectBins: ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"],
            node: ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"],
            typescriptRunners: ["/opt/homebrew/bin/tsx", "/usr/local/bin/tsx", "/opt/homebrew/bin/ts-node", "/usr/local/bin/ts-node"],
            go: ["/usr/local/go/bin/go", "/opt/homebrew/bin/go", "/usr/local/bin/go"],
            rust: [path.join(userHome, ".cargo", "bin", "rustc"), "/opt/homebrew/bin/rustc", "/usr/local/bin/rustc"],
            dotnet: ["/usr/local/share/dotnet/dotnet", "/opt/homebrew/bin/dotnet"],
            php: ["/opt/homebrew/bin/php", "/usr/local/bin/php", "/usr/bin/php"],
            kotlinc: ["/opt/homebrew/bin/kotlinc", "/usr/local/bin/kotlinc"],
            swift: ["/usr/bin/swift"],
            ruby: ["/opt/homebrew/opt/ruby/bin/ruby", "/usr/local/opt/ruby/bin/ruby", "/usr/bin/ruby"],
            rRoots: ["/Library/Frameworks/R.framework/Versions"],
            dart: ["/opt/homebrew/bin/dart", "/usr/local/bin/dart"]
        };
    }

    return {
        cpp: ["/usr/bin/g++", "/usr/bin/clang++", "/usr/local/bin/g++"],
        c: ["/usr/bin/gcc", "/usr/bin/clang", "/usr/local/bin/gcc"],
        javaRoots: ["/usr/lib/jvm"],
        pythonRoots: [],
        pythonDirectBins: ["/usr/bin/python3", "/usr/local/bin/python3"],
        node: ["/usr/bin/node", "/usr/local/bin/node"],
        typescriptRunners: ["/usr/local/bin/tsx", "/usr/bin/tsx", "/usr/local/bin/ts-node", "/usr/bin/ts-node"],
        go: ["/usr/local/go/bin/go", "/usr/bin/go"],
        rust: [path.join(userHome, ".cargo", "bin", "rustc"), "/usr/bin/rustc", "/usr/local/bin/rustc"],
        dotnet: ["/usr/bin/dotnet", "/usr/local/share/dotnet/dotnet"],
        php: ["/usr/bin/php", "/usr/local/bin/php"],
        kotlinc: ["/usr/bin/kotlinc", "/usr/local/bin/kotlinc"],
        swift: ["/usr/bin/swift", "/usr/local/bin/swift"],
        ruby: ["/usr/bin/ruby", "/usr/local/bin/ruby"],
        rRoots: [],
        dart: ["/usr/bin/dart", "/usr/lib/dart/bin/dart", "/usr/local/bin/dart"]
    };
}

module.exports = {
    getPlatform,
    isWindows,
    isMacOS,
    isLinux,
    getExecutableExtension,
    withExecutableExtension,
    normalizePath,
    getPathDelimiter,
    getPathEnvValue,
    prependToPath,
    getPathEntries,
    isFileExecutable,
    findInPath,
    getToolchainSearchPaths
};
