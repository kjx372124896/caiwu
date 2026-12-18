# 数据管理页「数据表」结果区 UI 优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按表头定宽并支持自选显示列的「数据表」结果区：吸顶表头与首列、表内横纵滚动、重排工具栏与分页、空态/加载态，配套左侧列表字段数与下划线子标签。

**Architecture:** 纯渲染层改动。新增受控组件 `ColumnSettings`（列勾选浮层）；`DataPage` 的 `DatasetsView` 用 `<colgroup>` + `table-layout: fixed` 按表头算列宽，隐藏列保存在 `localStorage`（按数据集存隐藏键），只过滤渲染、不改查询接口；`styles.css` 增加结果区与浮层样式。

**Tech Stack:** React 19 + TypeScript + 原生 CSS + vitest / @testing-library/react / jsdom。

**Spec:** `docs/superpowers/specs/2026-12-18-data-page-table-ui-design.md`

## Global Constraints

- 不改后端接口、IPC、数据库或查询逻辑；关键词仍搜索全部字段，分页 `total` 不变。
- 原始报表、采集记录两个标签页的功能与结构不动（仅共享子标签条样式）。
- 保留可访问性语义：子标签 `button` + `aria-pressed`；`账期`/`关键词` label 可被 `getByLabelText` 找到；按钮名 `查询`、`上一页`、`下一页` 不变。
- 列宽公式：`clamp(96, 表头字数 × 14 + 32, 220)` 像素；单元格单行省略 + `title` 完整值。
- 不自动 git commit（用户未要求）。

## Review Focus

- `localStorage` 不可用、内容不是 JSON 数组或含已不存在的列名时不崩溃，忽略无效项按全部列显示。
- 新出现的字段（不在保存配置中）默认可见；隐藏第一列后吸顶固定列自动变为新的第一个可见列。
- 全部列被隐藏时显示“请在上方「列设置」中勾选要显示的列”引导，而不是空白表格或报错。
- 查询中输入保持旧数据且有加载指示，筛选无结果与空表提示区分并可一键清空筛选。
- 回车提交查询、重置筛选、分页在筛选后仍按已应用的筛选条件翻页。

---

### Task 1: ColumnSettings 列设置组件

**Files:**
- Create: `src/renderer/src/components/ColumnSettings.tsx`
- Create: `src/renderer/src/components/ColumnSettings.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export default function ColumnSettings(props: {
    columns: DatasetColumn[]   // from ../../../core/data/datasets
    visibleKeys: string[]
    onChange: (nextVisibleKeys: string[]) => void
  }): JSX.Element
  ```
- 触发按钮文本 `列设置 {visibleKeys.length}/{columns.length}`，`aria-expanded={open}`、`aria-haspopup="dialog"`。
- 浮层 `role="dialog"`、`aria-label="列设置"`：搜索框 `aria-label="搜索字段"`；复选框列表按 `columns` 顺序过滤 `key.includes(query)`，每项原生 checkbox + label（可访问名即列 key）；底部按钮 `全选`（`onChange(全部 key)`）、`清空`（`onChange([])`）。
- 点击浮层外或按 Esc 关闭（沿用 `MonthPicker.tsx` 的 document 监听写法）；勾选后浮层保持打开。

- [ ] **Step 1: 写失败测试** `ColumnSettings.test.tsx`
  - 渲染 `columns = [{key:'店铺',...},{key:'内部订单号',...},{key:'金额',...}]`、`visibleKeys=['店铺','内部订单号','金额']`，渲染后 `getByRole('button', { name: '列设置 3/3' })`，点击后 `getByRole('dialog', { name: '列设置' })` 出现且 3 个 checkbox 均 checked。
  - 取消“店铺” → `onChange` 收到 `['内部订单号','金额']`；再测点 `清空` → `onChange([])`、点 `全选` → 三项全选。
  - 搜索框输入 `订单` 后只剩“内部订单号”一个 checkbox。
  - 按 Esc 与点击浮层外（`userEvent.click(document.body)`）后 dialog 消失。
- [ ] **Step 2: 运行** `npx vitest run src/renderer/src/components/ColumnSettings.test.tsx` 确认失败（组件不存在）。
- [ ] **Step 3: 实现 `ColumnSettings.tsx`**（受控组件，内部只保存 `open` 与 `query`；勾选切换基于 `visibleKeys` 生成新数组传给 `onChange`，不就地修改 props）。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 2: DatasetsView 结果区重排、列宽与列显示持久化、样式

**Files:**
- Modify: `src/renderer/src/pages/DataPage.tsx`
- Modify: `src/renderer/src/styles.css`（替换 1427-1571 的 M2 数据管理样式段）
- Modify: `src/renderer/src/pages/DataPage.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `ColumnSettings`。
- Internal helpers in `DataPage.tsx`:
  - `columnWidth(label: string): number` → `Math.min(220, Math.max(96, label.length * 14 + 32))`
  - `HIDDEN_COLUMNS_STORAGE_PREFIX = 'data-page:hidden-columns:'`
  - `loadHiddenColumnKeys(datasetId: string, columns: DatasetColumn[]): string[]`：读 `localStorage.getItem(prefix + datasetId)`，try/catch；仅保留存在于 `columns` 的字符串键，否则 `[]`。
  - `saveHiddenColumnKeys(datasetId: string, hiddenKeys: string[]): void`：try/catch；空数组删 key，否则存 JSON 数组。
- `DatasetsView` 新增状态：`loading: boolean`、`hiddenKeys: string[]`（切表时用 `loadHiddenColumnKeys` 重置为 `[]`）。
- 渲染规则：
  - `visibleColumns = (result?.columns ?? selected.columns).filter(c => !hiddenKeys.includes(c.key))`；`ColumnSettings` 用 `selected.columns` 与 `visibleKeys = selected.columns.filter(...).map(c => c.key)`，`onChange(next)` 计算隐藏键（`selected.columns` 中不在 `next` 的 key）→ 更新 state + `saveHiddenColumnKeys`。
  - 面板头部：`<h3>{selected.title}</h3>` + `{selected.columns.length} 个字段` + `ColumnSettings`（靠右）。
  - 工具栏改为 `<form className="toolbar dataset-toolbar" onSubmit={handleSearch}>`：`账期` label + MonthPicker、`关键词` label + 搜索图标 + 文本框（Enter 由表单提交触发查询）、`查询`（type submit，primary-button）、当 `appliedPeriod || appliedKeyword` 时显示 `重置`（ghost-button，清空输入与已应用条件并重新默认查询）。
  - 表格：`visibleColumns.length === 0` 时显示提示“请在上方「列设置」中勾选要显示的列”；否则 `<table className="data-table dataset-table" style={{ width: totalWidth }}>`，内含 `<colgroup>`（每列 `<col style={{ width: columnWidth(col.label) }} />`），首行 `<th scope="col" className="sticky-col">`，每行首格 `<td className={index===0 ? 'cell-ellipsis sticky-col' : 'cell-ellipsis'} title={非空值}>`。表头与单元格均单行省略。
  - 空态：`result.rows.length === 0` 时居中显示：有已应用筛选 → “没有匹配的数据” + `清空筛选` 按钮（同重置逻辑）；无筛选 → “该数据表暂无数据”。不再在表格下方另放 `empty-hint`。
  - 加载态：`runQuery` 开始 `setLoading(true)`，序列号匹配时结束 `setLoading(false)`；`result` 已有数据时保持旧表格并给结果区加 `dataset-result-pane loading`（顶部细进度条，CSS 伪元素或独立条）；`result === null` 时显示居中“加载中…”。
  - 分页栏 `.dataset-footer`：左侧 `result.total > 0 ? \`第 ${offset + 1}–${offset + result.rows.length} 条，共 ${result.total} 条\` : '共 0 条'`；右侧 `result.total > PAGE_SIZE` 时 `上一页` / `{page} / {pageCount}` / `下一页`（`page = Math.floor(offset / PAGE_SIZE) + 1`）。
  - 左侧列表项按钮内：表名 + `<span className="dataset-item-meta">{dataset.columns.length} 个字段</span>`。
  - 子标签仅改 CSS 为下划线式（`.subtabs` 底部细线，`.subtab` 透明底 + 底部 2px 透明边框，`.subtab.active` 蓝色底边）。
- CSS 要点（`styles.css`）：`.dataset-layout` 保持两栏；`.dataset-result-pane` 内用 flex 列布局，表头滚动区 `.dataset-table-scroll`（`max-height: calc(100vh - 300px); min-height: 320px; overflow: auto;`，覆写/替代原 `.table-scroll` 用法但保留 `.table-scroll` 类不删）；`.dataset-table { table-layout: fixed; border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%; }`；`th`/`td` 固定高度约 36px、单行省略、`overflow: hidden; text-overflow: ellipsis; white-space: nowrap`；`thead th { position: sticky; top: 0; z-index: 2; background: #f6f8fa; }`；`.sticky-col { position: sticky; left: 0; }`、`th.sticky-col { z-index: 3 }`、行背景用 CSS 变量 `--row-bg`（白 / 斑马 `#fafbfc` / 悬停 `#f0f6ff`）让首列与表头吸顶不透明；`.dataset-loading-bar` 或 `.dataset-result-pane.loading::before` 顶部 2px 蓝色细条；列设置浮层样式（绝对定位在按钮下方靠右、边框 `#d0d7de`、圆角 8、阴影同 `month-picker-popover`、列表 `max-height: 280px; overflow: auto`）。给键盘焦点保留 `:focus-visible` 轮廓。

- [ ] **Step 1: 更新并新增失败测试** `DataPage.test.tsx`
  - 适配：数据表按钮查询改为 `getByRole('button', { name: /聚水潭订单明细/ })`、`/聚水潭退款明细/`；分页断言改为正则 `findByText(/共 120 条/)`；首屏默认表用 `getByText('第 1–1 条，共 1 条')`。
  - 新增用例：
    1. 回车查询：`getByLabelText('关键词')` 输入 `联调店` 后 `user.keyboard('{Enter}')`，`queryDataset` 收到 `keyword: '联调店', period: undefined, limit: 50, offset: 0`。
    2. 重置：先选账期查询，再清空关键词并填关键词查询，出现 `重置`；点击后输入框清空，`queryDataset` 收到 `period: undefined, keyword: undefined`，`重置` 消失。
    3. 空态：`queryDataset` 返回 `{ columns: COLUMNS, rows: [], total: 0 }` → 首屏显示 `该数据表暂无数据`，不显示 `清空筛选`；输入关键词查询后显示 `没有匹配的数据` 与 `清空筛选`，点击 `清空筛选` 后恢复默认查询且 `queryDataset` 最后参数 `keyword: undefined`。
    4. 列设置：点 `列设置 3/3` → 取消 `店铺` → 表格中不再有 `店铺` 列头（`queryByRole('columnheader', { name: '店铺' })` 为空），`内部订单号` 列头带 `sticky-col`，按钮变 `列设置 2/3`，`localStorage.getItem('data-page:hidden-columns:jst-orders')` 为 `["店铺"]`；重新渲染（cleanup 后 render 同 stub）仍只显示 2 列（新字段默认可见：让 mock `datasets` 加列 `备注` 验证该列可见）。
    5. 清空列：在列设置点 `清空` → 显示 `请在上方「列设置」中勾选要显示的列`，不渲染表格；点 `全选` 恢复。关闭浮层按 Esc。
    6. 损坏存储：`localStorage.setItem('data-page:hidden-columns:jst-orders', 'not-json')` 后渲染正常显示全部 3 列；存 `["不存在字段"]` 也正常。
    7. 列宽按表头：`table.querySelectorAll('col')` 的 `style.width` 依次为 `96px`（店铺）、`102px`（内部订单号）、`96px`（金额）；表头单元格与首列带 `cell-ellipsis`/`sticky-col`（按实现类名调整）。
    8. 左侧列表项显示 `3 个字段`。
  - `afterEach` 中清理 `localStorage.clear()`。
- [ ] **Step 2: 运行** `npx vitest run src/renderer/src/pages/DataPage.test.tsx` 确认新用例失败。
- [ ] **Step 3: 实现 `DataPage.tsx` 与 `styles.css`**（按上方 Interfaces 与 CSS 要点；不改 `RawFilesView`、`BatchesView` 逻辑）。
- [ ] **Step 4: 运行** `npx vitest run src/renderer/src/pages/DataPage.test.tsx src/renderer/src/components/ColumnSettings.test.tsx` 确认全部通过。
- [ ] **Step 5: 全量验证** `npm run typecheck` 与 `npm test` 均通过；检查 `git status` 确认只改动了计划内文件。
