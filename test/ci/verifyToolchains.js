const { ToolDetector } = require("../../src/detection/toolDetector");

async function main() {
    const detector = new ToolDetector();
    const tools = await detector.detectAllTools(true);

    console.log("Detected toolchains:");
    console.log(JSON.stringify(tools, null, 2));

    const missing = [];
    if (!tools.gcc) missing.push("gcc (C compiler)");
    if (!tools.gpp) missing.push("gpp (C++ compiler)");
    if (!tools.javaJdk || !tools.javaJdk.javac || !tools.javaJdk.java) {
        missing.push("javaJdk (javac & java)");
    }
    if (!tools.python) missing.push("python (Python interpreter)");
    if (!tools.node) missing.push("node (Node.js runtime)");
    if (!tools.tsRunner) missing.push("tsRunner (tsx or ts-node)");
    if (!tools.go) missing.push("go (Go toolchain)");
    if (!tools.rustc) missing.push("rustc (Rust compiler)");

    if (missing.length > 0) {
        console.error(`Missing required toolchains: ${missing.join(", ")}`);
        process.exitCode = 1;
    }

    const optional = ["dotnet", "php", "kotlinc", "swift", "ruby", "rscript", "dart"];
    const optionalMissing = optional.filter((k) => !tools[k]);
    if (optionalMissing.length > 0) {
        console.log(`Optional Tier 2 toolchains not installed on this runner: ${optionalMissing.join(", ")}`);
    }
}

main().catch((err) => {
    console.error("Toolchain verification failed:", err && err.stack ? err.stack : err);
    process.exitCode = 1;
});
