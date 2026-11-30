import {
  isModernRequirementAnalysisVersion,
  REQUIREMENT_QUALITY_VERSION,
  requirementAnalysisManifest,
} from '../../plugins/builtin/requirements/manifest';
import { TECHNICAL_DESIGN_QUALITY_VERSION } from '../../plugins/builtin/technical-design/manifest';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  REQUIREMENT_QUALITY_PROOF_KIND,
  TECHNICAL_ANALYSIS_DRAFT_KIND,
  TECHNICAL_ANALYSIS_FORM_KIND,
  TECHNICAL_QUALITY_PROOF_KIND,
} from './schemas';

type NodeVersion = { type: string; version: string };
export function getDocumentWorkflow(node: NodeVersion) {
  if (
    node.type === requirementAnalysisManifest.type &&
    isModernRequirementAnalysisVersion(node.version)
  ) {
    return {
      documentKind: 'requirement.doc',
      formKind: REQUIREMENT_ANALYSIS_FORM_KIND,
      draftKind: REQUIREMENT_ANALYSIS_DRAFT_KIND,
      qualityKind:
        node.version === REQUIREMENT_QUALITY_VERSION ? REQUIREMENT_QUALITY_PROOF_KIND : undefined,
      label: '需求分析',
      documentLabel: '需求文档',
    } as const;
  }
  if (node.type === 'ply.technical-design' && node.version === TECHNICAL_DESIGN_QUALITY_VERSION) {
    return {
      documentKind: 'technical.doc',
      formKind: TECHNICAL_ANALYSIS_FORM_KIND,
      draftKind: TECHNICAL_ANALYSIS_DRAFT_KIND,
      qualityKind: TECHNICAL_QUALITY_PROOF_KIND,
      label: '技术方案',
      documentLabel: '技术文档',
    } as const;
  }
}

export function isQualityDocumentNode(node: NodeVersion) {
  return !!getDocumentWorkflow(node)?.qualityKind;
}
