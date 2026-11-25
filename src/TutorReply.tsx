import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math-extended';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

const remarkPlugins = [remarkGfm, remarkMath];

export default memo(function TutorReply({ text }: { text: string }) {
  return <div className="tutor-reply tutor-markdown">
    <Markdown
      skipHtml
      disallowedElements={['img']}
      remarkPlugins={remarkPlugins}
      rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 500, maxSize: 12, strict: 'ignore' }]]}
      components={{ a: ({ href, children }) => <span title={href}>{children}</span> }}
    >{text}</Markdown>
  </div>;
});
