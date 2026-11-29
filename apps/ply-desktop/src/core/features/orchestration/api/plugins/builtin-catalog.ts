import { archiveManifest } from '../../plugins/builtin/archive/manifest';
import { bundleVerifyManifest } from '../../plugins/builtin/bundle-verify/manifest';
import { candidateReviewManifest } from '../../plugins/builtin/candidate-review/manifest';
import { developmentPlanManifest } from '../../plugins/builtin/development-plan/manifest';
import { legacyManifest } from '../../plugins/builtin/legacy/manifest';
import { manualAcceptanceManifest } from '../../plugins/builtin/manual-acceptance/manifest';
import { milestoneGateManifest } from '../../plugins/builtin/milestone-gate/manifest';
import { repoIntegrateManifest } from '../../plugins/builtin/repo-integrate/manifest';
import { repoTaskManifest } from '../../plugins/builtin/repo-task/manifest';
import { requirementsManifest } from '../../plugins/builtin/requirements/manifest';
import { technicalDesignManifest } from '../../plugins/builtin/technical-design/manifest';
import { testDesignManifest } from '../../plugins/builtin/test-design/manifest';
import { describeNodePlugin, type PluginDescriptor } from './protocol';

/** Metadata only: importing the catalog does not import plugin handlers. */
export const builtinPluginDescriptors: readonly PluginDescriptor[] = Object.freeze(
  [
    requirementsManifest,
    technicalDesignManifest,
    testDesignManifest,
    developmentPlanManifest,
    repoTaskManifest,
    repoIntegrateManifest,
    bundleVerifyManifest,
    milestoneGateManifest,
    candidateReviewManifest,
    manualAcceptanceManifest,
    archiveManifest,
    legacyManifest,
  ].map(describeNodePlugin)
);
