import {decodeHtmlEntities} from '@tiptap/core'
import {Check, Copy} from 'lucide-react'
import {Marked, type MarkedToken, type Token, type Tokens} from 'marked'
import {Fragment, memo, useEffect, useRef, useState, type ReactNode} from 'react'
import './chat-markdown.css'

const markdown = new Marked({gfm: true, breaks: true})
const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const

function externalHref(href: string) {
  try {
    const url = new URL(decodeHtmlEntities(href))
    if (['http:', 'https:', 'mailto:'].includes(url.protocol)) return url.href
  } catch {
    return undefined
  }
}

function CodeBlock({text, lang}: {text: string; lang?: string}) {
  const [status, setStatus] = useState('')
  const reset = useRef<number>(undefined)
  const language = lang?.trim().split(/\s+/, 1)[0] || '纯文本'
  useEffect(() => () => window.clearTimeout(reset.current), [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('已复制')
    } catch {
      setStatus('复制失败')
    }
    window.clearTimeout(reset.current)
    reset.current = window.setTimeout(() => setStatus(''), 1600)
  }

  return <div className="chat-code">
    <div className="chat-code-head">
      <span className="chat-code-language" title={language}>{language}</span>
      <button type="button" onClick={() => void copy()} title="复制代码" aria-label="复制代码">
        {status === '已复制' ? <Check aria-hidden="true"/> : <Copy aria-hidden="true"/>}
        <span aria-live="polite">{status || '复制'}</span>
      </button>
    </div>
    <pre tabIndex={0} aria-label={language + ' 代码'}><code>{text}</code></pre>
  </div>
}

function renderTokens(tokens: Token[]): ReactNode {
  return tokens.map((token, index) =>
    <Fragment key={index}>{renderToken(token as MarkedToken)}</Fragment>)
}

function renderList(token: Tokens.List) {
  const items = token.items.map((item, index) => <li key={index} className={item.task ? 'chat-markdown-task' : undefined}>
    {renderTokens(item.tokens)}
  </li>)
  return token.ordered ? <ol start={typeof token.start === 'number' ? token.start : undefined}>{items}</ol> : <ul>{items}</ul>
}

function renderTable(token: Tokens.Table) {
  return <div className="chat-markdown-table" tabIndex={0} role="region" aria-label="表格">
    <table>
      <thead><tr>{token.header.map((cell, index) => <th key={index} scope="col" style={{textAlign: cell.align ?? undefined}}>
        {renderTokens(cell.tokens)}
      </th>)}</tr></thead>
      <tbody>{token.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column} style={{textAlign: cell.align ?? undefined}}>
        {renderTokens(cell.tokens)}
      </td>)}</tr>)}</tbody>
    </table>
  </div>
}

function renderToken(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'paragraph': return <p>{renderTokens(token.tokens)}</p>
    case 'heading': {
      const Heading = headings[token.depth - 1]
      return <Heading>{renderTokens(token.tokens)}</Heading>
    }
    case 'blockquote': return <blockquote>{renderTokens(token.tokens)}</blockquote>
    case 'list': return renderList(token)
    case 'table': return renderTable(token)
    case 'code': return <CodeBlock text={token.text} lang={token.lang}/>
    case 'codespan': return <code>{token.text}</code>
    case 'checkbox': return <input type="checkbox" checked={token.checked} disabled aria-label={token.checked ? '已完成' : '未完成'}/>
    case 'strong': return <strong>{renderTokens(token.tokens)}</strong>
    case 'em': return <em>{renderTokens(token.tokens)}</em>
    case 'del': return <del>{renderTokens(token.tokens)}</del>
    case 'br': return <br/>
    case 'hr': return <hr/>
    case 'link':
    case 'image': {
      const href = externalHref(token.href)
      const content = token.type === 'image'
        ? decodeHtmlEntities(token.text) || token.href
        : renderTokens(token.tokens)
      return href ? <a href={href} target="_blank" rel="noopener noreferrer" title={token.title ?? href}>{content}</a> : content
    }
    case 'text': return token.tokens ? renderTokens(token.tokens) : decodeHtmlEntities(token.text)
    case 'escape': return token.text
    case 'html': return token.block ? <p className="chat-markdown-html">{token.text}</p> : token.text
    case 'space':
    case 'def': return null
    default: return token.raw
  }
}

export const ChatMarkdown = memo(function ChatMarkdown({text}: {text: string}) {
  return <div className="chat-markdown">{renderTokens(markdown.lexer(text))}</div>
})
