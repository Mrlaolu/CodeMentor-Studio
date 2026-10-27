import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=await fs.realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'));
for(const name of ['dist','dist-electron']){
  const target=path.resolve(root,name);
  if(path.dirname(target)!==root)throw new Error('Build output escaped repository');
  const info=await fs.lstat(target).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!info)continue;
  if(info.isSymbolicLink()||await fs.realpath(target)!==target)throw new Error('Refusing to clean linked build output');
  await fs.rm(target,{recursive:true,force:true});
}
