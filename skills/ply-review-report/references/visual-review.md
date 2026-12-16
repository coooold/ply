# 从评审结论生成离线报告

草稿 JSON 放在被审工作树之外，运行 `node "<技能目录>/bin/walkthrough.mjs" "<临时目录>/评审.json" "<指定目录>/review.html"`。只交付合成的 HTML。脚本直接读取差异、渲染 Mermaid、统一标题、三段正文、行段标注和弹窗；不用另外撰写 HTML 模板。

## 输入示例

示例只说明结构。按实际业务和源码填写，注释行号必须在所选差异中。

```json
{
  "subject": "订单保存超时重试",
  "verdict": "未通过",
  "business": "用户提交订单后，系统保存订单并扣减库存。写入失败时保留草稿。",
  "goal": "超时后自动重试同一笔提交，避免重复扣减库存。",
  "modifications": ["在 `save` 中增加超时重试分支。", "收到成功回执后清除草稿。"],
  "mermaid": "flowchart TD\nA[提交订单] --> B{写入成功？}\nB -->|是| C[清除草稿]\nB -->|超时| D[重试一次]\nD -->|成功| C\nD -->|失败| E[保留草稿]\nclick D href \"#save-n2\"",
  "calls": [
    {"caller":"submit","callee":"save","effect":"读取订单号，发起首次写入。","code":"save-n1"},
    {"caller":"save","callee":"put","effect":"超时后再次提交订单，成功时清除草稿。","code":"save-n2"}
  ],
  "projects": [{
    "root": "/work/cart",
    "base": "HEAD",
    "notes": {
      "src/save.ts": {
        "id": "save",
        "annotations": [
          {"line":18,"end":21,"feature":"将订单号传给 `put`。","review":"只有写入成功才清除草稿。"},
          {
            "line":24,
            "feature":"超时后重试一次。",
            "review":"重试重新生成了 `request_id`。",
            "issue":{
              "severity":"P1",
              "title":"首次写入成功但回执超时会重复扣库存",
              "impact":"同一笔订单会扣减两次库存。",
              "cause":"服务端按 `request_id` 去重。首次写入成功后，第二次请求使用新标识，服务端视为新订单。",
              "fix":"两次提交复用同一 `request_id`。",
              "verify":"模拟首次写入后响应超时，断言只创建一笔订单，库存只扣一次。",
              "cases":[
                {"input":"首次写入成功，回执丢失","before":"扣一次","after":"扣两次","intent":"验证重试幂等性"},
                {"input":"首次写入失败","before":"不扣减","after":"重试成功，扣一次","intent":"区分未写入与回执丢失"}
              ]
            }
          }
        ]
      }
    }
  }]
}
```

## 写作与定位

- `subject` 写业务对象和改动，脚本追加「代码评审报告」。`verdict` 是主审判定。正文从 `business` 和 `goal` 开始；迁移写原有触发条件、处理规则、用户结果和迁移目的。`modifications` 逐条陈述实现改动，不用提问、讲解提示或重复图意。
- `mermaid` 使用真实的 `flowchart` 或 `graph` 语法，画出核心判断、分支和汇合，节点短而具体。可用 `click 节点 href "#文件ID-n序号"` 关联实现。生成时优先用 Mermaid CLI（可指定 `PLY_MMDC`），否则使用 Chrome/Chromium 和随 Ply 提供的 Mermaid；独立运行时可用 `PLY_CHROME` 和 `PLY_MERMAID_JS` 指定浏览器及本地 `mermaid.min.js`。渲染为内联 SVG 后交付，不需要读者联网或运行脚本。
- `calls` 按实际执行顺序填写调用方、直接依赖和功能行为，重点是传值、返回、状态变化和副作用。符号写原名，`code` 可指向文件或具体标注。其他文字中的代码标识符用反引号包裹，脚本转成 HTML 代码样式。
- 每仓一项，`root` 为项目根，`base` 与取证一致。默认采集合并基点至工作树及未跟踪文件。混有其他需求时用 `paths` 明列本次相对文件路径，排除交接文件和报告本身。同名项目用 `name` 区分。临时副本用 `ideRoot` 指向 Ply 需求关联的工作区根目录。非 Git 项目可提供 `snapshot` 数组，每项含 `path`、单字母 `status`、真实 unified diff 文本 `patch`。
- `notes` 用相对路径作键，重命名用新路径。每个文件的 `id` 以字母开头且全稿唯一，`annotations` 按行段填写，序号从 1 起。每段标出 `line` 和可选的 `end`（含两端），删除行用 `"side":"old"` 和旧行号；无行级差异时省略行号。功能说明讲该段作用，审查说明讲决定行为的实现。正常段不填 `issue`，不写“未发现问题”。
- 审查意见和未达成的验收条件合并到根因所在行段的 `issue`，写清具体故障与影响；弹窗用 `cause`、`fix`、`verify` 解释触发条件、根因、修法和复验。可用 `sample` 提供保留字段顺序的 JSON 字符串；枚举和新旧对照使用 `cases`，每行说明验证意图。不要把同一根因复制到所有调用处，也不要把测试日志、分支号或流程记录当成业务说明。
- 回读时从调用关系进入代码，双向点击标注，核对问题弹窗、Ply 内置 IDE 行号定位、窄屏和打印。生成失败时先修正输入或渲染环境，再重跑；不把图源码当作流程图交付。
