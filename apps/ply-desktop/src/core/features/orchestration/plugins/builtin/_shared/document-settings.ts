export function documentWritingSettings(defaultValue: string) {
  return {
    config: 'config.document-authoring',
    settings: [
      {
        key: 'documentInstructions',
        label: '文档编写要求',
        description:
          '用于新工作流的只读草稿与人工填写参考。清空后不附加编写要求，文档仍使用 Markdown。',
        defaultValue,
      },
    ],
  };
}
