import { promises as fs } from 'node:fs';
import path from 'node:path';
const pkg = JSON.parse(await fs.readFile('package.json','utf8'));
const lock = JSON.parse(await fs.readFile('package-lock.json','utf8'));
const dependencyList = 'docs/技术专题/npm依赖清单.md';
await fs.mkdir(path.dirname(dependencyList),{recursive:true});
await fs.mkdir('docs/licenses',{recursive:true});
const rows=[];
for(const [location, entry] of Object.entries(lock.packages)) {
  if(!location)continue;
  try {
    const meta=JSON.parse(await fs.readFile(path.join(location,'package.json'),'utf8'));
    let repository=typeof meta.repository==='string'?meta.repository:meta.repository?.url??meta.homepage??'';
    repository=repository.replace(/^git\+/,'').replace(/^git:\/\//,'https://').replace(/^github:/,'https://github.com/').replace(/\.git$/,'');
    rows.push(`| ${meta.name} | ${meta.version} | ${String(meta.license??entry.license??'参见包内声明').replace(/\|/g,'/')} | ${entry.dev?'开发/构建':'运行时'} | ${repository} |`);
    if(!entry.dev || Object.hasOwn(pkg.devDependencies,meta.name)) {
      const files=await fs.readdir(location);
      for(const name of files.filter(n=>/^(license|licence|notice|thirdpartynotices)/i.test(n))) {
        if(!(await fs.stat(path.join(location,name))).isFile())continue;
        await fs.copyFile(path.join(location,name),path.join('docs/licenses',meta.name.replaceAll('/','__')+'-'+name));
      }
    }
  }catch(e){if(e.code!=='ENOENT')throw e;}
}
rows.sort();
await fs.writeFile(dependencyList,'# 锁定依赖与许可\n\n由 `npm run licenses` 根据当前 package-lock.json 和已安装包生成。未修改第三方源码。可选平台依赖仅列本机已安装版本；完整依赖解析和校验值见 package-lock.json。\n\n| 包 | 固定版本 | 许可 | 用途类别 | 上游 |\n|---|---|---|---|---|\n'+rows.join('\n')+'\n');
console.log(`Recorded ${rows.length} installed dependencies; copied runtime/direct-tool license texts.`);
