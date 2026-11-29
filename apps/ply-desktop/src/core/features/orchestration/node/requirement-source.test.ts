import { describe, expect, it } from 'vitest';
import {
  isPublicPageAddress,
  pageText,
  resolvePublicRequirementLink,
  resolveRequirementSource,
} from './requirement-source';

describe('网页需求输入', () => {
  it('不把描述中的 URL 当作独立网页请求', async () => {
    const text = '请调整 https://127.0.0.1/ 中的布局。';
    await expect(resolveRequirementSource(text)).resolves.toBe(text);
  });

  it('取消后不开始读取独立链接', async () => {
    const cancellation = AbortSignal.abort(new Error('用户取消'));
    await expect(resolveRequirementSource('https://example.org/', cancellation)).rejects.toThrow(
      '用户取消'
    );
    await expect(
      resolvePublicRequirementLink('https://example.org/', cancellation)
    ).rejects.toThrow('用户取消');
  });

  it.each([
    'https://127.0.0.1/task',
    'https://example.invalid/requirements?sig=private',
    'https://example.invalid/requirements#private',
    'https://user:passwd@example.invalid/requirements',
  ])('匿名预览不会读取局域网、签名或认证链接 %s', async (link) => {
    await expect(resolvePublicRequirementLink(link)).resolves.toBeNull();
  });

  it.each([
    'https://127.0.0.1/task',
    'http://2130706433/',
    'file:///etc/hosts',
    'https://user:passwd@example.org/',
    'https://example.org:8443/',
  ])('拒绝访问本机、文件、携带凭据或非标准端口的链接', async (link) => {
    await expect(resolveRequirementSource(link)).rejects.toThrow('粘贴需求描述');
  });

  it.each([
    '0.0.0.0',
    '10.30.0.1',
    '100.100.100.200',
    '169.254.169.254',
    '172.31.0.1',
    '192.168.1.1',
    '198.18.0.1',
    '::ffff:7f00:1',
  ])('不向非公开地址 %s 发起请求', (ip) => expect(isPublicPageAddress(ip)).toBe(false));

  it('提取可见文本和实体，不读取脚本、样式或属性', () => {
    expect(isPublicPageAddress('93.184.216.34')).toBe(true);
    expect(
      pageText(
        '<html><style>secret-color</style><h1>修复 &amp; 验证</h1>' +
          '<!-- invisible --><script>danger()</script><p data-option="hidden">限制 &#x003C; 10</p></html>'
      )
    ).toMatch(/^修复 & 验证\s+限制 < 10$/);
  });
});
