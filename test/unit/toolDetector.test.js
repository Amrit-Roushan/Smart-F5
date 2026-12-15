const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ToolDetector, detectLanguage, parseJavaFile } = require("../../src/detection/toolDetector");

test("detectLanguage: maps languageIds and file extensions accurately", () => {
    assert.equal(detectLanguage("cpp", ".txt"), "cpp");
    assert.equal(detectLanguage("c", ".txt"), "c");
    assert.equal(detectLanguage("java", ".txt"), "java");
    assert.equal(detectLanguage("python", ".txt"), "python");

    assert.equal(detectLanguage("plaintext", ".cpp"), "cpp");
    assert.equal(detectLanguage("plaintext", ".cc"), "cpp");
    assert.equal(detectLanguage("plaintext", ".cxx"), "cpp");
    assert.equal(detectLanguage("plaintext", ".h"), "cpp");
    assert.equal(detectLanguage("plaintext", ".hpp"), "cpp");
    assert.equal(detectLanguage("plaintext", ".c"), "c");
    assert.equal(detectLanguage("plaintext", ".java"), "java");
    assert.equal(detectLanguage("plaintext", ".py"), "python");
    assert.equal(detectLanguage("plaintext", ".js"), "javascript");
    assert.equal(detectLanguage("plaintext", ".txt"), null);
});

test("parseJavaFile: resolves default package and nested package classpathRoot", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-java-"));
    try {
        const plainFile = path.join(tmpDir, "Hello.java");
        fs.writeFileSync(plainFile, "public class Hello { public static void main(String[] args) {} }");
        const plainInfo = parseJavaFile(plainFile);
        assert.equal(plainInfo.pkg, null);
        assert.equal(plainInfo.mainClass, "Hello");
        assert.equal(plainInfo.fullClassName, "Hello");
        assert.equal(plainInfo.classpathRoot, tmpDir);

        const pkgDir = path.join(tmpDir, "com", "example");
        fs.mkdirSync(pkgDir, { recursive: true });
        const pkgFile = path.join(pkgDir, "App.java");
        fs.writeFileSync(pkgFile, "package com.example;\npublic final class App {}");
        const pkgInfo = parseJavaFile(pkgFile);
        assert.equal(pkgInfo.pkg, "com.example");
        assert.equal(pkgInfo.mainClass, "App");
        assert.equal(pkgInfo.fullClassName, "com.example.App");
        assert.equal(pkgInfo.classpathRoot, tmpDir);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("ToolDetector: findWorkingPython returns null when no interpreter is valid", async () => {
    const detector = new ToolDetector({
        isExecutableWorking: async () => false,
        findInPath: () => ["C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe"],
        getConfiguredPythonPath: () => "C:\\invalid\\python.exe"
    });

    const python = await detector.findWorkingPython(true);
    assert.equal(python, null);
});

test("ToolDetector: findWorkingPython returns verified configured interpreter and caches", async () => {
    let checks = 0;
    const detector = new ToolDetector({
        isExecutableWorking: async (exe) => {
            checks += 1;
            return exe === "C:\\Python312\\python.exe";
        },
        findInPath: () => ["C:\\Other\\python.exe"],
        getConfiguredPythonPath: () => "C:\\Python312\\python.exe"
    });

    const first = await detector.findWorkingPython();
    const second = await detector.findWorkingPython();
    assert.equal(first, "C:\\Python312\\python.exe");
    assert.equal(second, "C:\\Python312\\python.exe");
    assert.equal(checks, 1);
});

test("ToolDetector: C/C++ detection skips legacy C:\\MinGW\\ paths and returns null if missing", async () => {
    const checked = [];
    const detector = new ToolDetector({
        isExecutableWorking: async (exe) => {
            checked.push(exe);
            return false;
        },
        findInPath: () => ["C:\\MinGW\\bin\\gcc.exe", "C:\\Tools\\gcc.exe"]
    });

    const gcc = await detector.findWorkingCCompiler(true);
    assert.equal(gcc, null);
    if (process.platform === "win32") {
        assert.ok(!checked.some((p) => p.toLowerCase().startsWith("c:\\mingw\\")));
    }
    assert.ok(checked.includes("C:\\Tools\\gcc.exe"));
});
