import { schemaRef, type NodePlugin } from '../../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  REQUIREMENT_QUALITY_PROOF_KIND,
  requirementAnalysisDraftSchema,
  requirementAnalysisFormSchema,
  requirementQualityProofSchema,
} from '../../../api/plugins/schemas';
import { requirementAnalysisHandler, requirementQualityHandler } from './analysis-handler';
import { requirementsHandler } from './handler';
import {
  requirementAnalysisManifest,
  requirementQualityManifest,
  requirementsManifest,
} from './manifest';

export const requirementsPlugin: NodePlugin = {
  manifest: requirementsManifest,
  handler: requirementsHandler,
};

export const requirementAnalysisPlugin: NodePlugin = {
  manifest: requirementAnalysisManifest,
  handler: requirementAnalysisHandler,
  schemas: [
    { ref: schemaRef(REQUIREMENT_ANALYSIS_FORM_KIND), parser: requirementAnalysisFormSchema },
    { ref: schemaRef(REQUIREMENT_ANALYSIS_DRAFT_KIND), parser: requirementAnalysisDraftSchema },
  ],
};

export const requirementQualityPlugin: NodePlugin = {
  manifest: requirementQualityManifest,
  handler: requirementQualityHandler,
  schemas: [
    ...(requirementAnalysisPlugin.schemas ?? []),
    { ref: schemaRef(REQUIREMENT_QUALITY_PROOF_KIND), parser: requirementQualityProofSchema },
  ],
};
