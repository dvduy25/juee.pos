'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/services/api-client';
import { auditLabels, branchNames, dateTime, labels, notificationLabels, number, transferStates, vnd, type Profile } from './admin-data';

type SessionRow = { id: string; surface?: 'admin' | 'customer'; staff: boolean; branch?: string; createdAt?: string; updatedAt?: string; expiresAt: string };

export function UserSessions({ userId, revoke }: { userId: string; revoke?: (id: string) => void }) {
  const [page, setPage] = useState(1);
  const result = useQuery({ queryKey: ['platform', 'users', userId, 'sessions', page], queryFn: () =>
    api<{ items: SessionRow[]; total: number; take: number }>(`/platform/users/${userId}/sessions?page=${page}`) });
  return <section><h3>Phiên đăng nhập còn hiệu lực</h3>
    {result.isPending && <div className="skeleton" aria-label="Đang tải phiên đăng nhập"/>}
    {result.error && <p className="error" role="alert">{result.error.message}</p>}
    {result.data?.items.length === 0 && <p className="muted">Chưa có phiên đăng nhập ở trang này.</p>}
    {result.data?.items.map(session => <div className="list-row support-row" key={session.id}>
      <div><strong>{session.surface === 'admin' ? 'Super Admin' : session.staff ? 'Chế độ nhân viên' : 'Tài khoản cửa hàng'}</strong>
        {session.branch && <small>{session.branch}</small>}
        <small>Mở lúc {dateTime(session.createdAt)} · Hết hạn {dateTime(session.expiresAt)}</small></div>
      {revoke && session.surface !== 'admin' && <button className="plain" type="button" onClick={() => revoke(session.id)}>Thu hồi phiên này</button>}
    </div>)}
    {result.data && (page > 1 || result.data.total > result.data.take) && <div className="actions pagination">
      <button className="plain" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Trang trước</button>
      <span>Trang {page}</span><button className="plain" type="button" disabled={page * result.data.take >= result.data.total}
        onClick={() => setPage(page + 1)}>Trang sau</button>
    </div>}
  </section>;
}

const auditFieldNames: Record<string, string> = {
  name: 'Tên', locked: 'Khóa', status: 'Trạng thái', startsAt: 'Bắt đầu', expiresAt: 'Hết hạn', planId: 'Mã gói',
  planVersionId: 'Mã phiên bản gói', requestedPlanVersionId: 'Mã phiên bản đã yêu cầu', code: 'Mã', published: 'Hiển thị',
  reference: 'Mã giao dịch', amountVnd: 'Số tiền', title: 'Tiêu đề', recipients: 'Số nơi nhận', count: 'Số bản ghi',
  revokedSessionId: 'Mã phiên đã thu hồi', reviewedAt: 'Thời điểm xác nhận', reviewedBy: 'Mã người xác nhận',
};

function auditValue(key: string, value: string | number | boolean | null) {
  if (value === null) return '—';
  if (typeof value === 'boolean') return value ? 'Có' : 'Không';
  if (key.endsWith('At') && typeof value === 'string') return dateTime(value);
  if (key === 'amountVnd' && /^\d+$/.test(String(value))) return vnd.format(BigInt(value));
  return labels[String(value)] ?? value;
}

export function SupportProfile({ section, item }: { section: string; item: Profile }) {
  if (section === 'branches' && item.branchSettings) {
    const flags = item.branchSettings;
    const food = ['CAFE', 'HYBRID', 'RESTAURANT'].includes(item.mode ?? '');
    return <div className="platform-profile">
      <dl className="platform-facts">
        <div><dt>Mã chi nhánh</dt><dd><code>{item.id}</code></dd></div>
        <div><dt>Mô hình</dt><dd>{branchNames[item.mode as keyof typeof branchNames]} {item.tenant?.demoMode && <small>Cửa hàng mẫu</small>}</dd></div>
        <div><dt>Doanh nghiệp</dt><dd>{item.tenant && <Link className="platform-link" href={`/super-admin/tenants?id=${item.tenant.id}`}>
          {item.tenant.name}</Link>}</dd></div>
        <div><dt>Ngày tạo</dt><dd>{dateTime(item.createdAt)}</dd></div>
        <div><dt>Nhận đặt trước</dt><dd>{{ OFF: 'Đang tắt', PAUSED: 'Tạm ngừng nhận', OPEN: 'Đang nhận' }[flags.booking]}</dd></div>
        <div><dt>Lần thu hóa đơn POS gần nhất</dt><dd>{dateTime(flags.paidAt)}</dd></div>
        {food && <><div><dt>Gọi món QR</dt><dd>{flags.qr === undefined ? 'Theo cấu hình từng bàn' : flags.qr ? 'Đang bật' : 'Đang tắt'}</dd></div>
          <div><dt>Gửi món QR</dt><dd>{flags.qrApproval ? 'Chờ nhân viên duyệt' : 'Gửi thẳng vào bếp'}</dd></div>
          <div><dt>Vị trí cửa hàng</dt><dd>{item.tenant?.demoMode ? 'Dùng thử' : flags.pinned ? 'Đã ghim' : 'Chưa ghim'}</dd></div></>}
        <div><dt>Tài khoản nhận chuyển khoản</dt><dd>{flags.bankConfigured ? 'Đã khai báo' : 'Chưa khai báo'}</dd></div>
        <div><dt>VNPAY</dt><dd>{flags.vnpayConfigured ? 'Đã liên kết' : 'Chưa liên kết'}</dd></div>
      </dl>
    </div>;
  }
  if (section === 'transfers') return <div className="platform-profile">
    <dl className="platform-facts">
      <div><dt>Số tiền ngân hàng báo</dt><dd>{vnd.format(item.amount ?? 0)}</dd></div>
      <div><dt>Giao dịch ngân hàng</dt><dd>{item.bankReference ?? item.transactionId}</dd></div>
      <div><dt>Nội dung chuyển khoản</dt><dd>{item.reference}</dd></div>
      <div><dt>Ghi nhận lúc</dt><dd>{dateTime(item.createdAt)}</dd></div>
      <div><dt>Trạng thái</dt><dd>{transferStates[item.status === 'MATCHED' ? 'matched' : item.reviewedAt ? 'reviewed' : 'pending']}</dd></div>
      <div><dt>Doanh nghiệp</dt><dd>{item.tenant ? <Link className="platform-link" href={`/super-admin/subscriptions?tenantId=${item.tenant.id}`}>
        {item.tenant.name}</Link> : '—'}</dd></div>
    </dl>
    {item.reviewReason && <p className="notice">{item.reviewReason}</p>}
    {item.reviewedAt && <section><h3>Ghi nhận đối soát</h3><p>{item.reviewNote}</p><small>{item.reviewer} · {dateTime(item.reviewedAt)}</small></section>}
    {item.invoices?.map(invoice => <div className="list-row" key={invoice.id}><span>Phiếu thu {invoice.reference}</span>
      <strong>{vnd.format(BigInt(invoice.amountVnd))}</strong></div>)}
  </div>;
  if (section === 'notifications') return <div className="platform-profile">
    <dl className="platform-facts">
      <div><dt>Loại</dt><dd>{notificationLabels[item.kind ?? ''] ?? item.kind}</dd></div>
      <div><dt>Người đăng</dt><dd>{item.actor?.name ?? '—'}</dd></div>
      <div><dt>Thời điểm đăng</dt><dd>{dateTime(item.publishedAt)}</dd></div>
      <div><dt>Doanh nghiệp nhận</dt><dd>{number.format(item.recipients ?? 0)}</dd></div>
    </dl><p className="support-message">{item.body}</p>
  </div>;
  if (section === 'audit-logs') {
    const keys = [...new Set([...Object.keys(item.auditBefore ?? {}), ...Object.keys(item.auditAfter ?? {})])];
    return <div className="platform-profile">
      <dl className="platform-facts">
        <div><dt>Thao tác</dt><dd>{auditLabels[item.action ?? ''] ?? item.action}</dd></div>
        <div><dt>Người thực hiện</dt><dd>{item.actor?.name ?? '—'} {item.actorId && <Link className="platform-link" href={`/super-admin/audit-logs?actorId=${item.actorId}`}>
          Xem thao tác cùng người</Link>}</dd></div>
        <div><dt>Đối tượng</dt><dd><Link className="platform-link" href={`/super-admin/audit-logs?targetId=${item.targetId}`}>{item.targetId}</Link></dd></div>
        <div><dt>Thời điểm</dt><dd>{dateTime(item.createdAt)}</dd></div>
      </dl><p className="support-message">{item.reason}</p>
      {!!keys.length && <div className="table-wrap"><table><thead><tr><th>Thông tin</th><th>Trước</th><th>Sau</th></tr></thead>
        <tbody>{keys.map(key => <tr key={key}><th scope="row">{auditFieldNames[key] ?? key}</th>
          <td>{auditValue(key, item.auditBefore?.[key] ?? null)}</td><td>{auditValue(key, item.auditAfter?.[key] ?? null)}</td></tr>)}</tbody>
      </table></div>}
    </div>;
  }
  return null;
}
