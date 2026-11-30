import { archiveManifest } from '../../plugins/builtin/archive/manifest';
import { bundleVerifyManifest } from '../../plugins/builtin/bundle-verify/manifest';
import { candidateReviewManifest } from '../../plugins/builtin/candidate-review/manifest';
import { developmentPlanManifest } from '../../plugins/builtin/development-plan/manifest';
import { simpleManualAcceptanceManifest } from '../../plugins/builtin/manual-acceptance/manifest';
import { milestoneGateManifest } from '../../plugins/builtin/milestone-gate/manifest';
import { repoIntegrateManifest } from '../../plugins/builtin/repo-integrate/manifest';
import { simpleRepoTaskManifest } from '../../plugins/builtin/repo-task/manifest';
import { requirementQualityManifest } from '../../plugins/builtin/requirements/manifest';
import { technicalDesignQualityManifest } from '../../plugins/builtin/technical-design/manifest';
import { testDesignManifest } from '../../plugins/builtin/test-design/manifest';
import { describeNodePlugin, type PluginDescriptor } from './protocol';

/** Metadata only: importing the catalog does not import plugin handlers. */
export const builtinPluginDescriptors: readonly PluginDescriptor[] = Object.freeze(
  [
    requirementQualityManifest,
    technicalDesignQualityManifest,
    testDesignManifest,
    developmentPlanManifest,
    simpleRepoTaskManifest,
    repoIntegrateManifest,
    bundleVerifyManifest,
    milestoneGateManifest,
    candidateReviewManifest,
    simpleManualAcceptanceManifest,
    archiveManifest,
  ].map(describeNodePlugin)
);
