import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRequirementAnalysisProgress,
  requirementMarkdownPreview,
} from './requirement-analysis-progress';

afterEach(() => vi.useRealTimers());

describe('需求分析实时草稿提取', () => {
  it('只解码未完成 JSON 中顶层 Markdown 的完整行', () => {
    const response = [
      '```json',
      '{"title":"退\\"款","goals":["内部说明：\\\"markdown\\\""],"markdown":"# 退款\\n说明：\\u6210\\u529f\\n尚未完成\\u621',
    ].join('\n');
    expect(requirementMarkdownPreview(response)).toBe('# 退款\n说明：成功\n');
    expect(requirementMarkdownPreview('{"markdown":"末行结束"}')).toBe('末行结束');
  });

  it('不展示前导说明、嵌套 Markdown、工具字段或非法转义', () => {
    for (const raw of [
      '思考：{"markdown":"不显示"}',
      '{"goals":{"markdown":"不显示"}}',
      '{"tool":{"text":"不显示"},"markdown":"不显示"}',
      '{"markdown":"非法\\j转义"}',
      '{"kind":"clarification","questions":["确认范围？"]}',
      '{"questions":[{"question":"确认范围？","options":["仅退款","含换货"],"markdown":"不显示"}],"markdown":"不显示"}',
      '{"title":"a","title":"b","markdown":"不显示"}',
    ]) {
      expect(requirementMarkdownPreview(raw)).toBeUndefined();
    }
  });

  it('兼容 Markdown 之前的新旧问题数组，不发布任何问题内容', () => {
    const questions = JSON.stringify([
      '历史澄清问题',
      { options: ['含"引号"、括号}与换行\n的选项', '订单和发货'], question: '影响范围？' },
    ]);
    expect(
      requirementMarkdownPreview('{"questions":' + questions + ',"markdown":"# 草稿\\n正文\\n待续')
    ).toBe('# 草稿\n正文\n');
  });

  it('保证敏感行完整后才处理，屏蔽凭据和未闭合的 PEM', () => {
    const response = '{"markdown":"# 标题\\nAuthorization: Bearer private-fixture';
    expect(requirementMarkdownPreview(response)).toBe('# 标题\n');
    expect(requirementMarkdownPreview(response + '\\n业务内容\\n')).toBe(
      '# 标题\nAuthorization: [REDACTED]\n业务内容\n'
    );
    expect(
      requirementMarkdownPreview(
        '{"markdown":"# 标题\\n-----BEGIN PRIVATE KEY-----\\nundisclosed-pem\\n'
      )
    ).toBe('# 标题\n');
  });
});

describe('需求分析实时预览作用域', () => {
  const key = { requirementId: 'req', attemptId: 'attempt', jobId: 'job' };

  it('立即展示首批正文、合并后续更新，读取须匹配需求、本轮和作业', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const onChange = vi.fn();
    const progress = createRequirementAnalysisProgress(onChange);
    const lease = progress.start(key, new AbortController().signal, 'claude');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(key, {
      sequence: 0,
      phase: 'preparing',
      provider: 'claude',
    });

    lease.update({ phase: 'writing', markdown: '# 标题' });
    expect(onChange).toHaveBeenLastCalledWith(key, {
      phase: 'writing',
      markdown: '# 标题',
      provider: 'claude',
      sequence: 1,
    });
    lease.update({ phase: 'writing', markdown: '# 标题\n内容' });
    lease.update({ phase: 'writing', markdown: '# 标题\n内容' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(progress.read('req', 'attempt', 'old-job')).toBeUndefined();
    expect(progress.read('req', 'another-attempt', 'job')).toBeUndefined();
    expect(progress.read('another-request', 'attempt', 'job')).toBeUndefined();
    const latest = { phase: 'writing', markdown: '# 标题\n内容', provider: 'claude', sequence: 2 };
    expect(progress.read('req', 'attempt', 'job')).toEqual(latest);
    vi.runOnlyPendingTimers();
    expect(onChange).toHaveBeenLastCalledWith(key, latest);
    expect(onChange).toHaveBeenCalledTimes(3);
    progress.dispose();
  });

  it('失效、替换和取消后忽略迟到回调并清掉定时通知', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const onChange = vi.fn();
    const progress = createRequirementAnalysisProgress(onChange);
    const oldAbort = new AbortController();
    const old = progress.start(key, oldAbort.signal);
    old.update({ phase: 'writing', markdown: '旧稿' });
    const newAbort = new AbortController();
    const current = progress.start({ ...key, jobId: 'new' }, newAbort.signal);
    oldAbort.abort();
    old.update({ phase: 'validating', markdown: '晚到的旧稿' });
    old.finish();
    expect(progress.read('req', 'attempt', 'new')).toEqual({ phase: 'preparing', sequence: 0 });
    current.update({ phase: 'writing', markdown: '本轮稿件' });
    newAbort.abort();
    current.update({ phase: 'validating' });
    vi.runOnlyPendingTimers();
    expect(progress.read('req', 'attempt', 'new')).toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(4);
  });
});
