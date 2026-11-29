import { lookup } from 'node:dns/promises';
import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';

const MAX_BYTES = 1024 * 1024;
const MAX_TEXT = 48_000;
const READ_ERROR = '无法读取网页正文，请确认链接公开可访问，或粘贴需求描述。';

// This background read never uses browser credentials, intranet addresses or local files.
export function isPublicPageAddress(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 88 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function pageText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^<>]{0,4096}>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<\/?(?:p|h[1-6]|li|div|article|section|br|tr)\b[^<>]{0,4096}>/gi, '\n')
    .replace(/<[^<>]{0,4096}>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (match, entity: string) => {
      const named: Record<string, string> = {
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        apos: "'",
        nbsp: ' ',
      };
      const decoded = named[entity.toLowerCase()];
      if (decoded) return decoded;
      const code =
        entity[1]?.toLowerCase() === 'x'
          ? Number.parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/[\t\f\r ]+/g, ' ')
    .replace(/\n\s*\n/g, '\n')
    .trim();
}

async function readPage(
  url: URL,
  signal: AbortSignal,
  redirects = 4,
  anonymousOnly = false
): Promise<string> {
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    (anonymousOnly && (url.search || url.hash)) ||
    redirects < 0
  )
    throw new Error(READ_ERROR);
  // Resolve only once per hop and dial the checked IP. The HTTP Host and TLS
  // server name stay on the original hostname; a DNS change cannot redirect the socket.
  const { address } = await lookup(url.hostname, { family: 4 });
  signal.throwIfAborted();
  if (!isPublicPageAddress(address)) throw new Error(READ_ERROR);

  const secure = url.protocol === 'https:';
  const request = secure ? requestHttps : requestHttp;
  return new Promise<string>((resolve, reject) => {
    const req = request(
      {
        hostname: address,
        port: secure ? 443 : 80,
        ...(secure && { servername: url.hostname }),
        path: url.pathname + url.search,
        headers: {
          Host: url.host,
          Accept: 'text/html,text/plain,text/markdown,application/xhtml+xml',
        },
        agent: false,
        signal,
      },
      (response) => {
        response.on('error', reject);
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          response.destroy();
          try {
            const next = new URL(location, url);
            if (secure && next.protocol !== 'https:') throw new Error(READ_ERROR);
            resolve(readPage(next, signal, redirects - 1, anonymousOnly));
          } catch (error) {
            reject(error);
          }
          return;
        }
        const contentType = response.headers['content-type'] ?? '';
        if (
          status < 200 ||
          status >= 300 ||
          !/^(text\/(?:html|plain|markdown)|application\/xhtml\+xml)(?:;|$)/i.test(contentType) ||
          (response.headers['content-encoding'] &&
            response.headers['content-encoding'] !== 'identity')
        ) {
          reject(new Error(READ_ERROR));
          response.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        response.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > MAX_BYTES) {
            reject(new Error(READ_ERROR));
            response.destroy();
          } else chunks.push(chunk);
        });
        response.once('end', () => {
          try {
            const charset = contentType.match(/charset\s*=\s*"?([\w-]+)/i)?.[1];
            const text = new TextDecoder(charset).decode(Buffer.concat(chunks));
            const content = /html/i.test(contentType.split(';')[0]) ? pageText(text) : text.trim();
            if (!content) throw new Error(READ_ERROR);
            resolve(content.slice(0, MAX_TEXT));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function readRequirementPage(
  url: URL,
  cancellation?: AbortSignal,
  anonymousOnly = false
): Promise<string> {
  const deadline = AbortSignal.timeout(10_000);
  const signal = cancellation ? AbortSignal.any([deadline, cancellation]) : deadline;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      readPage(url, signal, 4, anonymousOnly),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error(READ_ERROR));
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** Read only the anonymous standalone page body, never include its source URL. */
export async function resolvePublicRequirementLink(
  input: string,
  cancellation?: AbortSignal
): Promise<string | null> {
  cancellation?.throwIfAborted();
  try {
    return await readRequirementPage(new URL(input), cancellation, true);
  } catch {
    cancellation?.throwIfAborted();
    return null;
  }
}

export async function resolveRequirementSource(
  input: string,
  cancellation?: AbortSignal
): Promise<string> {
  cancellation?.throwIfAborted();
  const value = input.trim();
  // Embedded URLs in a description remain text; only a standalone link is fetched.
  if (!/^[a-z][a-z\d+.-]*:\/\/\S+$/i.test(value)) return value.slice(0, 128_000);
  try {
    const url = new URL(value);
    const content = await readRequirementPage(url, cancellation);
    return '网页来源：' + url.origin + url.pathname + '\n\n' + content;
  } catch {
    cancellation?.throwIfAborted();
    throw new Error(READ_ERROR);
  }
}
