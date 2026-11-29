import {
  allPass,
  deliver,
  exactRepositories,
  publish,
  read,
  readCandidates,
} from '../../../api/plugins/handler-support';
import { type NodeHandler, PluginError, sameRef } from '../../../api/plugins/protocol';
import {
  type ScenarioResult,
  candidateSetSchema,
  milestoneConfigSchema,
  testReportSchema,
} from '../../../api/plugins/schemas';
export const milestoneGateHandler: NodeHandler = {
  mode: 'once',
  validate: () => [],
  async run(ctx, host) {
    const { title, acceptance } = milestoneConfigSchema.parse(ctx.config);
    const candidates = await readCandidates(ctx, host, 'candidates');
    exactRepositories(candidates, ctx.repositoryIds);
    const repositoryReports = await Promise.all(
      (ctx.inputs.repositoryReports ?? []).map((ref) => read(host, ref, testReportSchema))
    );
    const ready =
      repositoryReports.length === candidates.length &&
      (ctx.inputs.candidates ?? []).every((ref) =>
        repositoryReports.some(
          (report) => sameRef(report.candidate, ref) && allPass(report.results)
        )
      );
    if (!ready) {
      return deliver(ctx, host, '单仓报告没有覆盖本里程碑的每个固定候选', { check: 'needs-work' });
    }
    const [bundle] = ctx.inputs.bundle ?? [];
    const [verification] = ctx.inputs.verification ?? [];
    let combinedResults: ScenarioResult[] = [];
    if (ctx.repositoryIds.length > 1) {
      if (!bundle || !verification) {
        return deliver(ctx, host, '缺少该版本的跨仓联调报告', { check: 'needs-work' });
      }
      const report = await read(host, verification, testReportSchema);
      const value = await read(host, bundle, candidateSetSchema);
      exactRepositories(value.candidates, ctx.repositoryIds);
      if (
        !sameRef(report.candidate, bundle) ||
        !allPass(report.results) ||
        candidates.some(
          (item) =>
            !value.candidates.some(
              ({ repositoryId, commit }) =>
                repositoryId === item.repositoryId && commit === item.commit
            )
        )
      ) {
        return deliver(ctx, host, '跨仓报告未验证本里程碑的同一组候选', {
          check: 'needs-work',
          candidate: bundle,
        });
      }
      combinedResults = report.results;
    } else if (bundle || verification) {
      throw new PluginError('INVALID_BINDING', '单仓里程碑不能绑定其他组合报告');
    }
    const candidate = bundle ?? (await publish(host, 'bundle', 'candidate.set', { candidates }));
    return deliver(ctx, host, `里程碑「${title}」验证已齐备，等待对照标准签收`, {
      candidate,
      outputs: { bundle: [candidate] },
      verification: [...repositoryReports.flatMap((report) => report.results), ...combinedResults],
      questions: acceptance.map((criterion) => '签收时核对：' + criterion),
    });
  },
};
