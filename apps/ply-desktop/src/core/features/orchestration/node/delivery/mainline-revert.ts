import {
  assertCommit,
  canonicalRepositoryRoot,
  deliveryGit,
  exactChangesReachTarget,
  fullCommit,
  hasAncestor,
  localBranchRef,
  rawTreeChanges,
  refCommit,
  retainCommit,
} from './git-retention';

export type VerifyMainlineRevertInput = {
  requirementId: string;
  repositoryPath: string;
  targetBranch: string;
  signedCommit: string;
  mergedCommit: string;
  revertCommit: string;
};

/** Observe a user's committed rollback. This never checks out, resets or writes the target ref. */
export async function verifyMainlineRevert(input: VerifyMainlineRevertInput) {
  const { mergedCommit, signedCommit, revertCommit } = input;
  [mergedCommit, signedCommit, revertCommit].forEach(assertCommit);
  const git = deliveryGit(await canonicalRepositoryRoot(input.repositoryPath));
  const target = await refCommit(git, await localBranchRef(git, input.targetBranch));
  if (
    !target ||
    mergedCommit === revertCommit ||
    (!(await hasAncestor(git, signedCommit, mergedCommit)) &&
      !(await exactChangesReachTarget(git, signedCommit, mergedCommit))) ||
    !(await hasAncestor(git, mergedCommit, revertCommit)) ||
    !(await hasAncestor(git, revertCommit, target))
  )
    throw new Error('目标分支没有包含所填的已合入提交和撤销提交。');
  const beforeMerge = await fullCommit(git, `${mergedCommit}^1`);
  const beforeRevert = await fullCommit(git, `${revertCommit}^1`);
  if (
    (await hasAncestor(git, signedCommit, beforeMerge)) ||
    (await exactChangesReachTarget(git, signedCommit, beforeMerge)) ||
    !(await hasAncestor(git, mergedCommit, beforeRevert))
  )
    throw new Error('填写的合入或撤销提交没有对应到目标分支上的实际变更。');
  const contribution = await rawTreeChanges(git, mergedCommit, beforeMerge);
  if (
    !contribution.length ||
    !contribution.equals(await rawTreeChanges(git, beforeRevert, revertCommit))
  )
    throw new Error('撤销提交的实际内容与所填的合入提交不匹配。');
  const pinRef = await retainCommit({ ...input, commit: revertCommit });
  return { actualCommit: revertCommit, targetHead: target, pinRef };
}
