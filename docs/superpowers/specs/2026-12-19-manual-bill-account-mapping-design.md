# 支付宝账单账号映射设计

日期：2026-12-19
状态：已确认

## 1. 目标

店铺支付宝账单、采购支付宝账单的 CSV 只有支付宝账号（`#账号：[...]`），没有店铺名称/采购号名称。导入前需要把支付宝账号映射为账号名称：

- 两张账单表**各自独立配置**映射（同一账号在两张表中可以有不同名称）。
- 在数据管理页选中这两张表时，在「导入账单」左侧增加「账号映射」按钮，弹窗中维护该表的账号映射。
- 导入账单时必须能查到 CSV 中账号的映射；找不到则拒绝整份文件，提示先配置账号映射。
- 映射到的账号名称写入导入数据表的「账号名称」列，同时写入原始文件的「所属名称」。

## 2. 非目标

- 不改变 CSV 解析规则，不要求用户手动编辑账单文件。
- 不合并两张账单表的数据，不做支付宝账号与账号管理页「账号」的自动关联。
- 不修改现有聚水潭/1688 采集入库流程。

## 3. 方案选择

考虑过两种映射作用域：

1. 全局共用：一个支付宝账号只对应一个名称，两张表共用配置。
2. **按账单表分别配置（已确认）**：映射以「数据集编号 + 支付宝账号」为唯一键，店铺账单和采购账单互不影响。

选择方案 2，避免同一支付宝账号在两类账单中需要不同名称时冲突。

## 4. 设计

### 4.1 数据库

迁移版本 3 新增表：

```sql
CREATE TABLE "支付宝账单账号映射" (
  "数据集编号" text NOT NULL,
  "账号编号" text NOT NULL,
  "账号名称" text NOT NULL,
  "更新时间" timestamptz NOT NULL,
  PRIMARY KEY ("数据集编号", "账号编号")
);
```

`数据集编号` 只允许 `store-alipay-bill` / `procurement-alipay-bill`，由服务端校验。

手动账单数据表新增「账号名称」列（放在第一列）。`manualDatasets.ts` 的预置列同步改为 `['账号名称', ...ALIPAY_BILL_HEADERS]`；新表首次导入时行对象把账号名称放在第一列，旧表在保存映射时重建列元数据把账号名称置首。

### 4.2 服务端

新增 `src/server/data/accountMappings.ts`：

- `listBillAccountMappings(db, datasetId)`：按账号编号排序列出映射。
- `saveBillAccountMapping(db, { datasetId, accountId, accountName }, now)`：校验数据集、账号（去空白、非空、仅允许 `ALIPAY_BILL_ACCOUNT_RE` 字符）、名称非空；按主键 upsert。同时：
  - 更新该数据集下该账号所有原始文件的 `所属名称`；
  - 若对应数据表已存在，确保有「账号名称」列及元数据，并把该账号历史行的「账号名称」更新为新名称。
- `removeBillAccountMapping(db, datasetId, accountId)`：删除映射；已导入的数据保留原账号名称。
- `getBillAccountMapping(db, datasetId, accountId)`：导入时读取映射，不存在返回 null。

`importManualBillAndIngest`（`rawFiles.ts`）：

1. 解析 CSV，得到 `accountId`、`period` 等。
2. 查询该 `datasetId + accountId` 的映射；没有则抛 `ValidationError`：`账单账号 <accountId> 未配置账号映射，请先点击「账号映射」配置后再导入`。此时不落盘、不创建原始文件。
3. 有映射时把 `账号名称` 写入每行数据（第一列），原始文件 `ownerName` 使用映射名称，`ownerId` 仍为支付宝账号。

接口（均走现有登录校验，POST JSON）：

- `POST /api/data/listBillAccountMappings` `{ datasetId }`
- `POST /api/data/saveBillAccountMapping` `{ datasetId, accountId, accountName }`
- `POST /api/data/removeBillAccountMapping` `{ datasetId, accountId }`

### 4.3 客户端与界面

- 共享类型 `BillAccountMapping { datasetId, accountId, accountName, updatedAt }`。
- `ServerApiClient`、`WorkbenchApp.data`、`WorkbenchApi.data`、IPC 通道及 preload 增加 list/save/remove 三个方法。
- 新增 `AccountMappingModal`（基于现有 `Modal`）：
  - 标题「账号映射 - <表名>」，提示只对当前表生效。
  - 顶部表单：支付宝账号、账号名称，支持新增与修改；校验非空并显示错误。
  - 列表展示已有映射（支付宝账号、账号名称、更新时间），每行支持「修改」「删除」。
  - 保存/删除后刷新列表并通知父组件；关闭弹窗时父组件重新加载数据表列表和当前查询，使历史行的新「账号名称」立即显示。
- `DataPage` 的 `DatasetsView`：在 `selected.manualImport` 时，于「导入账单」左侧显示「账号映射」按钮，点击打开当前表的映射弹窗。
- `ImportBillModal` 保持现有逐文件导入与错误展示；未映射错误会显示为 `导入失败：...请先点击「账号映射」配置后再导入`。

### 4.4 测试

- 服务端：映射增删改查、参数校验、两表隔离；未映射导入返回 400 且不产生原始文件/数据行；映射后导入成功，`账号名称` 列首列写入且原始文件 `ownerName` 为映射名称；修改映射会回填历史行与原始文件名称；删除映射后历史数据保留。
- 客户端/IPC：三个新方法的请求与转发。
- 渲染端：手动表显示「账号映射」且在「导入账单」左侧；弹窗加载/新增/修改/删除；未映射导入失败展示提示。
- 回归 `npm test`、`npm run typecheck`、`npm run build`。
