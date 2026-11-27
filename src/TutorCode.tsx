import { memo, useEffect, useState } from 'react';
import { editor } from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';
import 'monaco-editor/languages/features/json/register.js';
import type { Settings } from '../shared/types';

const languages: Record<string, string> = {
  c: 'cpp', cpp: 'cpp', 'c++': 'cpp', cxx: 'cpp', cc: 'cpp', h: 'cpp', hpp: 'cpp',
  js: 'javascript', javascript: 'javascript', py: 'python', python: 'python',
  sh: 'shell', bash: 'shell', shell: 'shell', json: 'json',
};

export default memo(function TutorCode({ text, language, theme }: { text: string; language?: string; theme: Settings['theme'] }) {
  const id = language && Object.hasOwn(languages, language) ? languages[language] : undefined;
  const [colored, setColored] = useState<{ text: string; id: string; theme: Settings['theme']; html: string }>();
  useEffect(() => {
    if (!id || !text) return;
    let live = true;
    void editor.colorize(text, id, { tabSize: 4 }).then(html => {
      if (live) setColored({ text, id, theme, html });
    }).catch(() => {});
    return () => { live = false; };
  }, [text, id, theme]);
  if (colored?.text === text && colored.id === id && colored.theme === theme) {
    // Monaco emits token spans with the source text escaped.
    return <code className="tutor-code-tokens" dangerouslySetInnerHTML={{ __html: colored.html }} />;
  }
  return <code>{text}</code>;
});
