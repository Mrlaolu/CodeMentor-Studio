import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {extractFile}=require('@electron/asar');
const archive=path.resolve('release/win-unpacked/resources/app.asar');
const files=[];
async function walk(folder){for(const entry of await fs.readdir(folder,{withFileTypes:true})){const name=path.join(folder,entry.name);if(entry.isDirectory())await walk(name);else files.push(name);}}
await walk('dist');await walk('dist-electron');files.push('assets/icon.png');
const checked=[];
for(const file of files){const name=file.split(path.sep).join('/');const source=await fs.readFile(file);const packaged=extractFile(archive,path.normalize(name));if(!source.equals(packaged))throw new Error(`Packaged content mismatch: ${name}`);checked.push({file:name,sha256:createHash('sha256').update(source).digest('hex')});}
const sourcePackage=JSON.parse(await fs.readFile('package.json','utf8'));
const packagedPackage=JSON.parse(extractFile(archive,'package.json').toString());
if(sourcePackage.version!==packagedPackage.version)throw new Error('Packaged version mismatch');
const installerSha256=createHash('sha256').update(await fs.readFile('release/CodeMentor-Studio-0.1.0-Setup.exe')).digest('hex');
await fs.mkdir('artifacts',{recursive:true});
await fs.writeFile('artifacts/packaged-files.json',JSON.stringify({version:sourcePackage.version,installerSha256,checked},null,2));
console.log(`Verified ${checked.length} packaged application files; installer SHA-256 ${installerSha256}`);
