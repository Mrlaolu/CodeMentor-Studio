import * as monaco from 'monaco-editor/editor/editor.api.js';
import type {Settings} from '../shared/types';
let enabled=true;
export function configureCompletion(settings:Settings){enabled=settings.completionEnabled;}
const kinds=[monaco.languages.CompletionItemKind.Text,monaco.languages.CompletionItemKind.Method,monaco.languages.CompletionItemKind.Function,monaco.languages.CompletionItemKind.Constructor,monaco.languages.CompletionItemKind.Field,monaco.languages.CompletionItemKind.Variable,monaco.languages.CompletionItemKind.Class,monaco.languages.CompletionItemKind.Interface,monaco.languages.CompletionItemKind.Module,monaco.languages.CompletionItemKind.Property,monaco.languages.CompletionItemKind.Unit,monaco.languages.CompletionItemKind.Value,monaco.languages.CompletionItemKind.Enum,monaco.languages.CompletionItemKind.Keyword,monaco.languages.CompletionItemKind.Snippet];
const snippets=[
  {label:'cout',insertText:'std::cout << ${1:value} << "\\n";',detail:'标准输出'},
  {label:'cin',insertText:'std::cin >> ${1:value};',detail:'标准输入'},
  {label:'printf',insertText:'printf("${1:%d}\\n", ${2:value});',detail:'C 标准输出'},
  {label:'scanf',insertText:'scanf("${1:%d}", &${2:value});',detail:'C 标准输入'},
  {label:'for',insertText:'for (int ${1:i} = 0; ${1:i} < ${2:n}; ++${1:i}) {\n\t$0\n}',detail:'计数循环'},
  {label:'main',insertText:'int main() {\n\t$0\n\treturn 0;\n}',detail:'程序入口'},
  {label:'if',insertText:'if (${1:condition}) {\n\t$0\n}',detail:'条件判断'},
];
monaco.languages.registerCompletionItemProvider('cpp',{
  triggerCharacters:['.',':','>'],
  async provideCompletionItems(model,position,_context,token){
    if(!enabled)return {suggestions:[]};
    const word=model.getWordUntilPosition(position);
    const range={startLineNumber:position.lineNumber,endLineNumber:position.lineNumber,startColumn:word.startColumn,endColumn:word.endColumn};
    const builtins=snippets.map(s=>({...s,range,kind:monaco.languages.CompletionItemKind.Snippet,insertTextRules:monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,sortText:'z-'+s.label}));
    // The URI carries the real project-relative path, never an arbitrary filesystem capability.
    const file=new URLSearchParams(model.uri.query).get('file');
    if(!file||!window.desktop)return {suggestions:builtins};
    const version=model.getVersionId();
    const response=await window.desktop.completion({file,content:model.getValue(),line:position.lineNumber,column:position.column});
    if(token.isCancellationRequested||!enabled||model.isDisposed()||model.getVersionId()!==version)return {suggestions:[]};
    const semantic=response.ok?response.value.map(item=>({label:item.label,insertText:item.insertText,detail:item.detail,sortText:item.sortText??'a-'+item.label,range:item.range??range,kind:kinds[(item.kind??1)-1]??monaco.languages.CompletionItemKind.Property,insertTextRules:item.snippet?monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet:undefined})):[];
    return {suggestions:[...semantic,...builtins.filter(s=>!semantic.some(i=>i.label.trim()===s.label))]};
  },
});
