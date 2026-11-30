import { schemaRef, type NodePlugin } from '../../../api/plugins/protocol';
import {
  TECHNICAL_ANALYSIS_DRAFT_KIND,
  TECHNICAL_ANALYSIS_FORM_KIND,
  TECHNICAL_QUALITY_PROOF_KIND,
  requirementAnalysisFormSchema,
  technicalAnalysisDraftSchema,
  technicalQualityProofSchema,
} from '../../../api/plugins/schemas';
import { technicalDesignQualityHandler } from './analysis-handler';
import { technicalDesignHandler } from './handler';
import { technicalDesignManifest, technicalDesignQualityManifest } from './manifest';

export const technicalDesignPlugin: NodePlugin = {
  manifest: technicalDesignManifest,
  handler: technicalDesignHandler,
};

export const technicalDesignQualityPlugin: NodePlugin = {
  manifest: technicalDesignQualityManifest,
  handler: technicalDesignQualityHandler,
  schemas: [
    { ref: schemaRef(TECHNICAL_ANALYSIS_FORM_KIND), parser: requirementAnalysisFormSchema },
    { ref: schemaRef(TECHNICAL_ANALYSIS_DRAFT_KIND), parser: technicalAnalysisDraftSchema },
    { ref: schemaRef(TECHNICAL_QUALITY_PROOF_KIND), parser: technicalQualityProofSchema },
  ],
};
