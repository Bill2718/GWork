# G1 · 本机合成采购 POC

## 输入与结果

采购 XLSX 和取样 CSV 采用同一组 5 条合成订单。制度文本的编号为 GWORK-POLICY-001。结构化制度 fixture 约定截至 2026-11-30，以自然日计算，未收数量大于 0 且逾期 7 天及以上列为高风险。

| 身份 | 可见订单 | 逾期 | 未收数量合计 | 高风险 |
| --- | --- | --- | --- | --- |
| A | 4 | 2 | 35 | GWORK-P001 |
| B | 1 | 1 | 100 | GWORK-P003 |

合成数据通过本机回环地址运行。官方 DSH 发现并调用采购 MCP，将实际调用结果写入会话并带入模型请求。服务端从临时 Grant 获取 A/B 范围。测试核对跨范围直接取单、非法参数与范围覆盖尝试、过期和撤销凭证。报告只处理 DSH 获得的订单 ID，承诺日期需与 Excel 一致，未收数量采用查询结果。报告程序实际生成可编辑的 XLSX、PPTX、DOCX、PDF，并生成记录版本、制度、媒体类型、大小及 SHA-256 的 `artifacts.json`。输出目录存在时拒绝覆盖；单文件 writer 原子发布且拒绝覆盖。PDF 使用 ReportLab `STSong-Light` reader-provided CID 字体，不嵌入字体，缺少 CJK 字体的阅读器可能替换字形。

## 复现

准备 Node.js 24.22.3、pnpm 10.34.9、uv 0.12.10。以下命令从仓库根目录执行。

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
uv run --project skills/procurement-report --frozen --python 3.12.14 python skills/procurement-report/batch_acceptance.py \
  --out "$working_dir/t09-100"
```

应用输出为 `$working_dir/report-v1` 中的四种文件和清单。测试同时核对两种身份的结果、原件哈希、四种文件的解析与拒绝覆盖。批量验收命令生成 25 组版本号不同的合成产物，覆盖 0/1/5/20/100 条风险行，各 5 组，并对 XLSX/PPTX/DOCX/PDF 逐份进行内容断言；随后使用 LibreOffice 转换四种格式、由 pypdf 回读转换结果。2026-12-01 本机结果：LibreOffice 26.2.2.2，100/100 成功、0 失败，全部 100 份内容断言通过。100 行样本转换后 XLSX 1 页、PPTX 15 页、DOCX 4 页、PDF 5 页；20 行样本 PPTX 3 页、PDF 2 页。`acceptance.json` 记录每个文件的 SHA-256、工作负载及结果。该结果证明本机合成产物在 LibreOffice 中可打开/转换，不代表 Microsoft Office 原生兼容性或生产验收。已通过 LibreOffice 渲染 DOCX/PDF 单份样本；在本机调用 DOCX 渲染器时设 `FONTCONFIG_FILE=/opt/homebrew/etc/fonts/fonts.conf`，否则捆绑 LibreOffice 找不到系统字体配置。T09 仍未完成：需在目标 Office/阅读器矩阵测量原生打开率并进行用户内容核对。Excel 输入 SHA-256 为 `ece6adad292c481ff02c001dd9b197fb0eed1fe4b1868a7ae43577ae41564e44`。

2026-12-01 Microsoft Office/Preview 原生抽样：Excel 打开 0 条和 1 条风险行的 XLSX 各 1 份（2/2）；Word 打开 100 行 DOCX 1 份（1/1，整页缩放检查首页统计和 6 列完整，末页覆盖最后记录及数据范围说明；Word 显示 3 页，LibreOffice 为 4 页）；PowerPoint 打开 100 行 PPTX 1 份（15 张）；Preview 打开同组 PDF 1 份（5 页）。抽查文件仅为合成产物，未修改或保存。该样本仅证明代表文件可由当前本机应用打开，不足以计算 Office 原生打开率或全 100 份内容正确率；DOCX 跨渲染器分页差异仍需评估。

2026-12-01 扩展 T09 合成回归：`batch_acceptance.py` 在源文件内容断言之外，新增 LibreOffice 渲染 PDF 的订单 ID 全量文本断言。命令 `uv run --project skills/procurement-report --frozen --python 3.12.14 python skills/procurement-report/batch_acceptance.py --out /tmp/gwork-t09-render-20261201-a` 生成 100 份文件（DOCX/XLSX/PPTX/PDF 各 25）；LibreOffice 26.2.2.2 转换 100/100，源文件断言 100/100，渲染 PDF 文本断言 100/100。逐项结果及 SHA-256 在 `/tmp/gwork-t09-render-20261201-a/acceptance.json`。该文本断言可发现预期订单 ID 在转换结果中缺失，不能证明视觉布局正确或目标 Office 原生打开；T09 仍未通过，Word 与 LibreOffice 的 3/4 页差异也尚未做同文件逐页视觉比较。

对 bundle 025 的 100 行 DOCX 又以 LibreOffice 26.2.2.2 单独渲染并逐页目视检查：4 页均为 A4 横向；续页表头重复，订单行未见截断或跨页拆分，末页保留全部余项和数据范围说明。页图、DOCX/PDF、四种 bundle 025 产物及批量清单保存在本机忽略目录 `.poc/t09-layout-2026-12-01/`，不进入 Git。此检查确认当前 LibreOffice 版面完整，但不能解释 Word 三页与 LibreOffice 四页差异；Word 导出 PDF 的同文件对照仍需解锁本机 Office 环境。

本轮用固定本机模型响应验证 SDK 接口，制度数据由固定 fixture 提供。模型质量、多模型路由、WeKnora 真实检索与 ACL、Microsoft Office 批量可用率和企业准入进入对应后续验证。
