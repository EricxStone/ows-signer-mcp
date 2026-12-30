// xrpl is CommonJS but requires ESM-only packages. Node 22 can do that; jest cannot.
const { createHash } = require("node:crypto");
const ts = require("typescript");

const moduleKind = (options) =>
  options.supportsStaticESM ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS;

module.exports = {
  process(source, filename, options) {
    const { outputText } = ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: {
        module: moduleKind(options),
        target: ts.ScriptTarget.ES2022,
        allowJs: true,
        esModuleInterop: true,
      },
    });
    return { code: outputText };
  },
  getCacheKey(source, filename, options) {
    return createHash("sha256")
      .update(`${filename}\0${moduleKind(options)}\0${ts.version}\0${source}`)
      .digest("hex");
  },
};
