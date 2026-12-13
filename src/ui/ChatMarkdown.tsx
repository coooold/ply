import {decodeHtmlEntities} from '@tiptap/core'
import {Marked, type MarkedToken, type Token, type Tokens} from 'marked'
import {Fragment, memo, type ReactNode} from 'react'
import {useI18n} from '../i18n/index.ts'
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
  const {t}=useI18n()
  const language = lang?.trim().split(/\s+/, 1)[0] || t('chat.plainText')

  return <div className="chat-code">
    <div className="chat-code-head">
      <span className="chat-code-language" title={language}>{language}</span>
    </div>
    <pre tabIndex={0} aria-label={t('chat.code',{language})}><code>{text}</code></pre>
  </div>
}

function TaskMark({checked}:{checked:boolean}){
  const {t}=useI18n()
  return <span className="chat-task-mark" role="img" aria-label={t(checked?'chat.step.done':'chat.incomplete')}>{checked?'☑':'☐'}</span>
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

function MarkdownTable({token}:{token:Tokens.Table}) {
  const {t}=useI18n()
  return <div className="chat-markdown-table" tabIndex={0} role="region" aria-label={t('chat.table')}>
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
    case 'table': return <MarkdownTable token={token}/>
    case 'code': return <CodeBlock text={token.text} lang={token.lang}/>
    case 'codespan': return <code>{token.text}</code>
    case 'checkbox': return <TaskMark checked={token.checked}/>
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
