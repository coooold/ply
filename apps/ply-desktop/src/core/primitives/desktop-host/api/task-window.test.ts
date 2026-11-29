import { describe, expect, it } from 'vitest';
import { parseTaskWindow, taskWindowUrl } from './task-window';

describe('task window launch route', () => {
  it('sets route parameters without changing the trusted renderer origin or path', () => {
    const rendererUrl = 'app://emdash/index.html';
    const target = {
      projectId: 'https://example.invalid/evil?x=y',
      taskId: '取消订单 & 审核',
      conversationId: '#conversation',
    };
    const url = new URL(taskWindowUrl(rendererUrl, target));
    expect(url.protocol).toBe('app:');
    expect(url.host).toBe('emdash');
    expect(url.pathname).toBe('/index.html');
    expect(parseTaskWindow(url.search)).toEqual(target);
  });

  it('requires an explicit task route and both task and project IDs', () => {
    expect(parseTaskWindow('?projectId=p&taskId=t')).toBeUndefined();
    expect(parseTaskWindow('?window=task&projectId=p')).toBeUndefined();
    expect(parseTaskWindow('?window=task&projectId=p&taskId=t')).toEqual({
      projectId: 'p',
      taskId: 't',
    });
  });
});
