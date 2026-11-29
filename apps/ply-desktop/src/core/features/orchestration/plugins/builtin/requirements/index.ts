import { schemaRef, type NodePlugin } from '../../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  requirementAnalysisDraftSchema,
  requirementAnalysisFormSchema,
} from '../../../api/plugins/schemas';
import { requirementAnalysisHandler } from './analysis-handler';
import { requirementsHandler } from './handler';
import { requirementAnalysisManifest, requirementsManifest } from './manifest';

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
