import { z } from 'zod';
import { workbenchLayout } from '@core/primitives/layouts/api';
import { defineSubject } from '@core/primitives/subjects/api';
import { defineView } from '@core/primitives/views/api';

const requirementParams = z.object({ requirementId: z.string().min(1) });
export const requirementSubject = defineSubject({
  kind: 'requirement',
  key: requirementParams,
  encode: ({ requirementId }) => requirementId,
});

export const requirementsViewDef = defineView({
  id: 'requirements',
  params: requirementParams,
  layout: workbenchLayout,
  historyKey: ({ requirementId }) => requirementId,
  subject: requirementSubject,
});
