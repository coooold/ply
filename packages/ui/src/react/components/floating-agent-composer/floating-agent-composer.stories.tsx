import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { FloatingAgentComposer } from './floating-agent-composer';

const meta = {
  title: 'Components/FloatingAgentComposer',
  component: FloatingAgentComposer,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof FloatingAgentComposer>;
export default meta;

type Story = StoryObj<typeof meta>;

function ScrollExample({ initiallyRunning = false }: { initiallyRunning?: boolean }) {
  const [value, setValue] = useState(initiallyRunning ? '' : '订单取消后要保留审计记录。');
  const [running, setRunning] = useState(initiallyRunning);
  const [activity, setActivity] = useState(initiallyRunning ? '正在更新业务规则章节' : '');
  return (
    <div style={{ width: 'min(42rem, 90vw)', height: '24rem', overflowY: 'auto' }}>
      <article style={{ padding: '1rem', minHeight: '38rem' }}>
        <h2>订单取消与售后处理</h2>
        <p>未支付订单可由订单所有人主动取消。成功后更新订单状态，同一次取消不会重复触发通知。</p>
        <h3>验收标准</h3>
        <p>重复提交两次取消请求仍只产生一条审计记录。</p>
      </article>
      <FloatingAgentComposer
        value={value}
        onChange={setValue}
        onSend={() => {
          setValue('');
          setRunning(true);
          setActivity('正在更新业务规则章节');
        }}
        onInterrupt={() => {
          setRunning(false);
          setActivity('已中断当前修改');
        }}
        onFinish={() => {
          setRunning(false);
          setActivity('已结束澄清');
        }}
        running={running}
        activity={activity}
        label="补充需求澄清"
        placeholder="补充背景，或告诉 Agent 要修改什么…"
        finishLabel="结束澄清"
      />
    </div>
  );
}

export const Editing: Story = {
  args: { value: '', onChange: () => {}, onSend: () => {} },
  render: () => <ScrollExample />,
};

export const DuringGeneration: Story = {
  args: { value: '', onChange: () => {}, onSend: () => {} },
  render: () => <ScrollExample initiallyRunning />,
};
