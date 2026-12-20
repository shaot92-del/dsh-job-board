# 安全复核证据 — v2.10.3 @ 72e653a2c5c0

## 结论范围

- 独立安全复核人：`sec-reviewer-ext-r2b`；对象：冻版代码 `72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a` 及其构建的 2.10.3 包。
- 原始报告：`<EVIDENCE_ROOT>/integration/ext-r2-recheck/security-after-fix-r2b.md`（22,886 B，sha256 `098a8c5b3878fb2a8f0c659c86009f81d2b65636ebd7b8028d205b341f2119e7`）。
- 复核裁决：**PASS**；**P0=0 / P1=0**；非阻断 **P2=1**（F1）、**P3=3**（F2/F3/F4），另有 TR-05 极端 refund 残余 **P3**。该 PASS 是安全发现严重度结论，不等于没有已知残余，不等于用户发布授权或人类验收完成。
- 本文件是证据整理汇总，不是新一轮独立安全复审；原文未修改，原文中的私有路径示例及用于测试的凭据格式样例不复制入仓库。

## 报告载明的验证活动

- R1 定向安全/回归 8/8 PASS。
- R2 回归 64/64 PASS。
- R3 维护规则 10/10 PASS（MR-01 6-way synced）。
- R4 工作树 clean（冻版代码树未改；证据重建仅 docs）。
- 本次本地完整 `prepublishOnly` 复跑再次确认 unit 1032 pass / 0 fail 与全部静态门禁 exit 0；独立复核原始计数以原报告为准。

## 已接受并延期的残余项（全部目标 2.10.4）

| 编号 | 严重度 | 标题 / 机理（整理） | 源报告位置 | 处置 |
|---|---|---|---|---|
| DEF-01 / F1 | P2 | JSON/字典带引号敏感键绕过三端弱规则（F1 加固后仍可在特定转义/引号形态下规避）。三端：`lib/worker/log.js`（约 L42）、`lib/solo-board.mjs`（约 L93）、`tools/board_server.py`（约 L233）。 | security-after-fix-r2b.md F1 | DEFERRED_APPROVED，2.10.4 |
| DEF-02 / F2 | P3 | 敏感头名称被吞：部分敏感 header 名在日志脱敏时未保留可辨识名称。位置约 `log.js:34`、`solo-board.mjs:85`、`board_server.py:225`。 | 同上 F2 | DEFERRED_APPROVED，2.10.4 |
| DEF-03 / F3 | P3 | Digest / OAuth 多参数认证值尾部残留：多参数形态只遮住前缀，尾部仍可能留在日志。位置约 `log.js:24`、`solo-board.mjs:75`、`board_server.py:215`。 | 同上 F3 | DEFERRED_APPROVED，2.10.4 |
| DEF-04 / F4 | P3 | 良性 `PWD` 路径误遮：脱敏规则对非敏感 PWD 路径过度匹配，丢失可读排障信息。位置约 `solo-board.mjs:93`、`board_server.py:233`。 | 同上 F4 | DEFERRED_APPROVED，2.10.4 |
| DEF-05 / TR-05 残余 | P3 | 极端情形 `refund().ok=false` 时仍写入 refunded 字样，记账/文案与真实退款结果可能不一致（正常路径已有防护，仅极端残余）。 | 同上 TR-05 | DEFERRED_APPROVED，2.10.4 |

说明：上述行号/描述按原报告整理，供修复定位；具体补丁必须以 2.10.4 新取证为准。未将延期项写成本版已修、已豁免或零风险。

## 用户批准记录

- 批准人角色：用户（人类）；`approval_ref=USER-MSG-2026-12-21T01:03+08:00-EXT-R2B-DEFERRALS`；时间 2026-12-21 01:03（Asia/Shanghai）。
- 书面依据：本次会话中用户针对包含 F1(P2)+F2/F3/F4(P3)+TR-05 残余 P3 延期至 2.10.4、不阻断 v2.10.3 的请示，回复「可以」。
- 批准范围：仅将上述 5 项登记为 2.10.4 延期项、不阻断 v2.10.3；不包含任何 P0/P1 豁免（本版无 P0/P1）、不包含其他人类签收类别、不包含发布不可逆授权。
- 到期/复审点：2.10.4 review；责任人：security-reviewer / agent-runner-owner；回归守卫：F1–F4 三端脱敏定向用例 + TR-05 异常退款反向用例纳入 2.10.4 修复验收（见 signoffs.json deferred_items）。

## 红线状态

- 未 push / tag / GitHub Release / npm publish / npm login。
- 未修改/吊销任何 token/profile；App 联调 operator 与 admin 保留不动。
- 本证据不输出真实密钥；凭据格式样例与私有路径不写入本轮新证据。卫生范围/排除见 hygiene-verification.md。
