// Loads a file from apps/web/lib for a unit test: compiles the TypeScript and runs it in a context of its own.
// Its imports from the same folder ("./name") load the same way. Any other import is an error, so that the helpers
// stay free of React and other packages.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const lib = path.join(__dirname, '../../lib');
// What browsers offer beyond the JavaScript language; a new context has only the language itself.
const browser = { URL, URLSearchParams, FormData, TextDecoder, setTimeout, clearTimeout };

/**
 * @param {string} name File name without its extension, such as "taxes".
 * @param {object} [globals] More globals, or replacements, for the file and its imports, such as a fake `fetch`.
 */
function load(name, globals = {}) {
  const source = fs.readFileSync(path.join(lib, `${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    ...browser,
    ...globals,
    exports: {},
    require: (id) => {
      if (id.startsWith('./')) return load(id.slice(2), globals);
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context, { filename: `${name}.ts` });
  return context.exports;
}

module.exports = { load };
