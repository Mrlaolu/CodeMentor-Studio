import { isValidElement, memo, type ReactElement } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math-extended';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import TutorCode from './TutorCode';
import type { Settings } from '../shared/types';

const remarkPlugins = [remarkGfm, remarkMath];

export default memo(function TutorReply({ text, theme }: { text: string; theme: Settings['theme'] }) {
  return <div className="tutor-reply tutor-markdown">
    <Markdown
      skipHtml
      disallowedElements={['img']}
      remarkPlugins={remarkPlugins}
      rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 500, maxSize: 12, strict: 'ignore' }]]}
      components={{
        a: ({ href, children }) => <span title={href}>{children}</span>,
        pre: ({ children }) => {
          const code = children as ReactElement<{ className?: string; children?: string }>;
          if (!isValidElement(code) || code.type !== 'code' || typeof code.props.children !== 'string') return <pre>{children}</pre>;
          const language = /^language-([\w+-]+)$/.exec(code.props.className ?? '')?.[1].toLowerCase();
          return <pre><TutorCode text={code.props.children.replace(/\n$/, '')} language={language} theme={theme} /></pre>;
        },
      }}
    >{text}</Markdown>
  </div>;
});
