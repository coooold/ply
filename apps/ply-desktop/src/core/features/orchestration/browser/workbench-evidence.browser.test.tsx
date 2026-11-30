import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { getDocumentWorkflow } from '../api/plugins/document-workflow';
import type { Ref } from '../api/plugins/protocol';
import {
  REQUIREMENT_QUALITY_PROOF_KIND,
  TECHNICAL_QUALITY_PROOF_KIND,
} from '../api/plugins/schemas';
import { refKey, type StoredArtifact, type WorkflowDelivery } from '../api/workflow-state';
import { WorkbenchDeliveryEvidence } from './workbench-evidence';

it.each([
  {
    type: 'ply.requirements',
    version: '3.0.0',
    kind: 'requirement.doc',
    proofKind: REQUIREMENT_QUALITY_PROOF_KIND,
  },
  {
    type: 'ply.technical-design',
    version: '2.0.0',
    kind: 'technical.doc',
    proofKind: TECHNICAL_QUALITY_PROOF_KIND,
  },
])(
  '$kind 签收交付只展示与当前版本匹配的评分，下载仅包含原文',
  async ({ type, version, kind, proofKind }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const doc: Ref = { kind, schemaVersion: 1, id: 'doc', revision: '1' };
    const proof: Ref = { ...doc, kind: proofKind, id: 'proof' };
    const review = {
      rules: ['有可验证的成功条件'],
      result: {
        summary: '条件已明确',
        checks: [{ ruleIndex: 0, passed: true, score: 96, evidence: '列明了超时后可重试' }],
        ...(kind === 'technical.doc'
          ? {
              technical: {
                summary: '超时后可重试',
                modules: [{ repositoryId: 'api', path: '.', description: '超时后可重试' }],
                interfaces: [],
              },
            }
          : {
              goals: ['重试'],
              successCriteria: ['超时后可重试'],
              outOfScope: [],
            }),
      },
    };
    const body = '# 重试需求\n\n业务方原文。\n\n## 需求质量验收报告\n\n同名章节由用户维护。';
    const delivery: WorkflowDelivery = {
      id: 'old',
      attemptId: 'old-attempt',
      nodeId: 'requirements',
      outputs: { doc: [doc], quality: [proof] },
      inputs: {},
      check: 'pass',
      report: { ...doc, kind: 'delivery.report' },
      createdAt: '2026-11-30T08:00:00Z',
    };
    const render = (reviewedDocument: Ref) =>
      act(async () =>
        root.render(
          <WorkbenchDeliveryEvidence
            delivery={delivery}
            decisions={[]}
            selected={false}
            documentWorkflow={getDocumentWorkflow({ type, version })}
            artifacts={
              new Map<string, StoredArtifact>([
                [refKey(doc), { ref: doc, value: { markdown: body } }],
                [refKey(proof), { ref: proof, value: { ...review, document: reviewedDocument } }],
              ])
            }
            projectNames={new Map()}
            documents={{ anchorId: () => 'document', target: () => undefined, open: () => {} }}
          />
        )
      );
    try {
      await render(doc);
      await expect
        .element(page.getByRole('heading', { name: '验收结果', exact: true }))
        .toBeVisible();
      await expect.element(page.getByText('同名章节由用户维护。')).toBeVisible();
      await expect.element(page.getByText('96/100', { exact: true })).toBeVisible();
      const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      await page.getByRole('button', { name: '下载 .md' }).click();
      const file = create.mock.calls.at(-1)?.[0];
      expect(file).toBeInstanceOf(Blob);
      expect(await (file as Blob).text()).toBe(body);
      // A proof for a different revision must not label this requirement as reviewed.
      await render({ ...doc, revision: '2' });
      await expect
        .element(page.getByRole('heading', { name: '验收结果', exact: true }))
        .not.toBeInTheDocument();
      expect(container.textContent).not.toContain('96/100');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  }
);
