import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {extractFile}=require('@electron/asar');
const sourcePackage=JSON.parse(await fs.readFile('package.json','utf8'));
const buildRoot=sourcePackage.build.directories.output;
const archive=path.resolve(buildRoot,'win-unpacked/resources/app.asar');
const files=[];
async function walk(folder){for(const entry of await fs.readdir(folder,{withFileTypes:true})){const name=path.join(folder,entry.name);if(entry.isDirectory())await walk(name);else files.push(name);}}
await walk('dist');await walk('dist-electron');files.push('assets/icon.png');
const checked=[];
for(const file of files){const name=file.split(path.sep).join('/');const source=await fs.readFile(file);const packaged=extractFile(archive,path.normalize(name));if(!source.equals(packaged))throw new Error(`Packaged content mismatch: ${name}`);checked.push({file:name,sha256:createHash('sha256').update(source).digest('hex')});}
const packagedPackage=JSON.parse(extractFile(archive,'package.json').toString());
if(sourcePackage.version!==packagedPackage.version)throw new Error('Packaged version mismatch');
const helper=await fs.readFile('native/bin/console-runner.exe');
if(!helper.equals(await fs.readFile(path.join(buildRoot,'win-unpacked/resources/console-runner.exe'))))throw new Error('Native console runner mismatch');
checked.push({file:'resources/console-runner.exe',sha256:createHash('sha256').update(helper).digest('hex')});
const clangdFiles=[];
async function walkClangd(folder){for(const entry of await fs.readdir(folder,{withFileTypes:true})){const name=path.join(folder,entry.name);if(entry.isDirectory())await walkClangd(name);else clangdFiles.push(name);}}
const clangdRoot=path.resolve('vendor/clangd_23.1.0');await walkClangd(clangdRoot);
for(const file of clangdFiles){const relative=path.relative(clangdRoot,file);const source=await fs.readFile(file);if(!source.equals(await fs.readFile(path.join(buildRoot,'win-unpacked/resources/clangd',relative))))throw new Error(`Packaged clangd mismatch: ${relative}`);checked.push({file:'resources/clangd/'+relative.split(path.sep).join('/'),sha256:createHash('sha256').update(source).digest('hex')});}
const installerSha256=createHash('sha256').update(await fs.readFile(path.join(buildRoot,`CodeMentor-Studio-${sourcePackage.version}-Setup.exe`))).digest('hex');
await fs.mkdir('artifacts',{recursive:true});
await fs.writeFile('artifacts/packaged-files.json',JSON.stringify({version:sourcePackage.version,installerSha256,checked},null,2));
console.log(`Verified ${checked.length} packaged application files; installer SHA-256 ${installerSha256}`);
