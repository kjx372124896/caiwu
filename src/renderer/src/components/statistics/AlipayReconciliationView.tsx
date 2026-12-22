import type { JSX } from 'react'
import type {
  AlipayReconciliationResult,
  AlipaySourceResult,
} from '../../../../core/statistics/alipayReconciliation'
import { money } from '../procurement/format'

export interface AlipayReconciliationViewProps {
  result: AlipayReconciliationResult
}

function SourceSection(props: { title: string; source: AlipaySourceResult }): JSX.Element {
  const { title, source } = props
  return (
    <section className="card pr-view" aria-label={`${title}对账`}>
      <h3>{title}</h3>
      {source.warnings.length > 0 && (
        <div className="pr-warnings" role="status">
          <ul>
            {source.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>支付宝账号</th>
              <th className="num">期初余额</th>
              <th className="num">收入合计</th>
              <th className="num">支出合计</th>
              <th className="num">期末余额</th>
            </tr>
          </thead>
          <tbody>
            {source.accounts.length === 0 ? (
              <tr>
                <td colSpan={5} className="empty-hint">
                  暂无数据
                </td>
              </tr>
            ) : (
              source.accounts.map((account) => (
                <tr key={account.accountId}>
                  <td>
                    <div>{account.accountName}</div>
                    {account.accountName !== `账号 ${account.accountId}` && (
                      <div className="pr-sub">{account.accountId}</div>
                    )}
                  </td>
                  <td className="num">{money(account.openingBalanceCents)}</td>
                  <td className="num">{money(account.totalIncomeCents)}</td>
                  <td className="num">{money(account.totalExpenseCents)}</td>
                  <td className="num">{money(account.closingBalanceCents)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export default function AlipayReconciliationView(
  props: AlipayReconciliationViewProps,
): JSX.Element {
  const { result } = props
  return (
    <div className="pr-view">
      <SourceSection title="店铺支付宝" source={result.store} />
      <SourceSection title="采购支付宝" source={result.procurement} />
    </div>
  )
}
