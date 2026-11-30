import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Execute the actual TS modules in Node, using the same transpilation as the existing contracts.
const modules = new Map();
export async function sourceModule(relative) {
 const url = new URL(relative, import.meta.url);
 if (modules.has(url.href)) return modules.get(url.href);
 let source;
 try { source = await readFile(url, 'utf8'); }
 catch (error) {
  if (error.code !== 'ENOENT' || !url.pathname.endsWith('.ts')) throw error;
  try { source = await readFile(new URL(url.href + 'x'), 'utf8'); }
  catch (tsxError) {
   if (tsxError.code !== 'ENOENT') throw tsxError;
   return sourceModule(new URL(url.href.slice(0, -3) + '/index.ts').href);
  }
 }
 let output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText;
 const imports = [...output.matchAll(/from\s+(['"])([^'"]+)\1/g)];
 for (const match of imports) {
  const specifier = match[2];
  let resolved;
  if (specifier.startsWith('.')) {
   const target = new URL(specifier + '.ts', url);
   resolved = await sourceModule(target.href);
  } else resolved = import.meta.resolve(specifier);
  output = output.replace(match[0], 'from ' + JSON.stringify(resolved));
 }
 const result = 'data:text/javascript;base64,' + Buffer.from(output).toString('base64');
 modules.set(url.href, result);
 return result;
}
export const load = async relative => import(await sourceModule(relative));
