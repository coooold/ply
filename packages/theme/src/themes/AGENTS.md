# 样式主题开发指南

适用于全部 ply 桌面 UI。参考 [VS Code 主题色语义](https://code.visualstudio.com/api/references/theme-color)：
工作台颜色用语义角色，代码高亮按语法角色；主题只替换角色对应的值，不改组件布局或交互。

## 唯一来源

- 本目录的 `*.theme.ts` 是主题定义。内置 3 套亮色（Light、Light+、Solarized Light）、
  3 套暗色（Dark、Dark+、Solarized Dark）。桌面保存由 `id` 生成的主题类名，改名只改 `label`；
  `polarity` 是明暗元数据，消费方不应通过主题 ID 或 CSS 类名推断。
- `../core/contract/semantic-template.ts` 定义工作台颜色角色，`integrations.ts` 定义
  Monaco 和 xterm 颜色，`../core/contract/syntax-template.ts` 定义代码高亮的角色。
  调色板仅使用有限个共用色阶。状态和交互优先复用已有角色，例如 `foreground-error`、
  `surface-paper`、`selection`、`focus-ring`；不要给单个组件新增颜色。
- 模态弹窗与抽屉使用 `dialog-background`、`backdrop` 和现有阴影层级区分前后层，
  不通过外描边区分。内容中沿用 `background` 的视图与粘性标题继承弹窗底色。
- `typography.ts` 定义字体栈、读码和终端字阶，以及界面字阶和对应行高。
  默认共享一套字体配置。`typography` 可在单个主题中覆写字体和字号，
  不要在组件中硬编码字体/字号，避免测量逻辑和实际排版不一致。
- `../__generated__/` 是输出，不允许手改。注册列表见 `all-themes.ts`；
  增减主题、修改值或语义名称后，运行 `pnpm --filter @ply/theme build:theme`。
  验证桌面生产包时用 `pnpm run build`，确保内嵌主题 CSS 的 UI 和聊天包也刷新，
  不让旧构建产物覆盖新主题。

## UI 使用规则（无例外）

1. 所有由项目控制的 UI 色彩只能使用主题定义。组件 CSS / Vanilla Extract / Tailwind、
   内联样式、SVG、Canvas、编辑器及终端适配器均不得自带颜色字面量或第三方内置调色板，
   包括十六进制、颜色关键字、RGB/HSL/OKLCH 等函数、Tailwind 色阶类、颜色 fallback。
   无填充时用 `transparent` / `none`，继承现有主题色时可用 `currentColor`。
2. CSS 使用 `var(--em-<role>)`，VE 优先使用共享 `vars`，用类似 `foreground-error`
   的语义名表达含义，不要在新 UI 中直接使用颜色名称或底层色阶。
3. 常用界面字号用 `--em-text-xs`、`--em-text-sm`、`--em-text-base` 等；字体用
   `--em-font-sans`、`--em-font-mono`，行高用对应 `--line-height` 后缀变量。
   用数字字号做 JS 文本测量时读取主题的 `typography.sizes`，不要重新声明常量。
4. 必须把颜色转换为 JS 字符串的场景，从 `@ply/theme/resolved` 取当前主题的
   `getResolvedTheme(id)`；需要 sRGB Hex 时用 `toSrgbHex`。不要围绕 `emlight` /
   `emdark` 另写明暗调色板。`@ply/theme/manifest` 提供 UI 所需的轻量主题列表。
5. 如果没有合适角色，先尝试复用现有语义；确实缺失时，在集中定义中新增一个
   通用语义角色，说明它代表什么，并补齐全部六个主题和对比度测试，不为某一页面破例。
