import { schemaRef, type Port } from '../../../api/plugins/protocol';

export const port = (name: string, kind: string, count: Port['count'] = 'one'): Port => ({
  name,
  ...schemaRef(kind),
  count,
});
export const inputBrief = port('brief', 'requirement.brief');
export const inputRequirements = port('requirements', 'requirement.doc');
export const inputTechnical = port('technical', 'technical.doc');
export const inputScenarios = port('scenarios', 'test.plan');
export const inputInterfaces = port('interfaces', 'technical.interfaces');
export const inputBundle = port('bundle', 'candidate.set');
export const inputCandidates = port('candidates', 'repo.commit', 'many');
export const inputBase = port('base', 'repo.commit', 'optional');
export const outputCommit = port('commit', 'repo.commit');
export const outputBundle = port('bundle', 'candidate.set');
export const outputVerification = port('verification', 'test.report');
export const inputReview = port('review', 'candidate.review');
export const inputAcceptance = port('acceptance', 'manual.acceptance');
