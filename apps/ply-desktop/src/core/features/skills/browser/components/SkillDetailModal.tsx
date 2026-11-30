import { Markdown } from '@ply/ui/react/components';
import { Dialog } from '@ply/ui/react/primitives';
import type { SkillHubSkill } from '@core/features/skills/api/skill-hub';
import { useMarkdownLinkOpener } from '@core/primitives/external-links/browser';
import { defineModal } from '@core/primitives/modals/react';

export function SkillDetailModal({ hubSkill }: { hubSkill: SkillHubSkill }) {
  const openLink = useMarkdownLinkOpener((href) => !/^https?:\/\//iu.test(href));

  return (
    <>
      <Dialog.Header>
        <Dialog.Title className="font-sans text-base tracking-normal text-foreground normal-case">
          {hubSkill.displayName}
        </Dialog.Title>
        <Dialog.Description>来自 SkillHub，无需安装。</Dialog.Description>
      </Dialog.Header>
      <Dialog.Body>
        <Markdown
          content={hubSkill.content}
          variant="compact"
          allowHtml={false}
          allowImages={false}
          isolateMermaid
          className="text-foreground"
          onOpenLink={openLink}
        />
      </Dialog.Body>
    </>
  );
}

export const skillDetailModal = defineModal<void>()({
  id: 'skillDetailModal',
  component: SkillDetailModal,
  size: 'lg',
});
