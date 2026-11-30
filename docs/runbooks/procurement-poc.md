# G1 · 本机合成采购 POC

## 输入与结果

采购 XLSX 和取样 CSV 采用同一组 5 条合成订单。制度文本的编号为 GWORK-POLICY-001。结构化制度 fixture 约定截至 2026-11-30，以自然日计算，未收数量大于 0 且逾期 7 天及以上列为高风险。

| 身份 | 可见订单 | 逾期 | 未收数量合计 | 高风险 |
| --- | --- | --- | --- | --- |
| A | 4 | 2 | 35 | GWORK-P001 |
| B | 1 | 1 | 100 | GWORK-P003 |

合成数据通过本机回环地址运行。官方 DSH 发现并调用采购 MCP，将实际调用结果写入会话并带入模型请求。服务端从临时 Grant 获取 A/B 范围。测试核对跨范围直接取单、非法参数与范围覆盖尝试、过期和撤销凭证。报告只处理 DSH 获得的订单 ID，承诺日期需与 Excel 一致，未收数量采用查询结果。XLSX 与 PPTX 由报告程序实际生成，两份文件均使用可编辑单元格或表格，输出目录存在时拒绝覆盖。

## 复现

准备 Node.js 24.14.1、pnpm 10.33.0、uv 0.12.10。以下命令从仓库根目录执行。

```sh
pnpm install --frozen-lockfile
pnpm build
working_dir=$(mktemp -d)
GWORK_CAPTURE_ORDERS="$working_dir/orders-a.json" pnpm --filter @gwork/procurement-mcp exec node --test test/dsh.test.mjs
uv run --project skills/procurement-report --frozen --python 3.12.14 python skills/procurement-report/report.py \
  --input tests/fixtures/procurement/orders-input.xlsx \
  --authorized "$working_dir/orders-a.json" \
  --policy tests/fixtures/procurement/policy.json \
  --out "$working_dir/report-v1"
uv run --project skills/procurement-report --frozen --python 3.12.14 python -m unittest discover -s skills/procurement-report -v
```

应用输出为 `$working_dir/report-v1` 中的 XLSX 与 PPTX。测试同时核对两种身份的结果、原件哈希和拒绝覆盖。已通过 LibreOffice Calc 与 Impress 渲染本机链路生成的文件。Excel 输入 SHA-256 为 `ece6adad292c481ff02c001dd9b197fb0eed1fe4b1868a7ae43577ae41564e44`。

本轮用固定本机模型响应验证 SDK 接口，制度数据由固定 fixture 提供。模型质量、多模型路由、WeKnora 真实检索与 ACL、Microsoft Office 批量可用率和企业准入进入对应后续验证。
