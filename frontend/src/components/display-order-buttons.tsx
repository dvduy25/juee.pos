'use client';

import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { useBusiness, useAction } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';

export function DisplayOrderButtons({ path, name, productType, sharedCatalog = false }: {
  path: string; name: string; productType?: 'FOOD' | 'RETAIL'; sharedCatalog?: boolean;
}) {
  const { t } = useLanguage();
  const { role, membership } = useBusiness();
  const action = useAction();
  const [notice, setNotice] = useState('');
  if (sharedCatalog ? role !== 'OWNER' && !membership.canEditSharedCatalog : role !== 'OWNER' && role !== 'MANAGER') return null;
  async function move(direction: 'up' | 'down') {
    setNotice('');
    const result = await action.send<{ moved: boolean }>(path, { direction, ...(productType ? { type: productType } : {}) },
      { method: 'PATCH', idempotent: true, message: '' });
    if (result) setNotice(t(result.moved ? "Đã đổi thứ tự hiển thị." :
      direction === 'up' ? "Mục này đã ở đầu danh mục." : "Mục này đã ở cuối danh mục."));
  }
  return <div className="display-order">
    <div className="menu-position-control" role="group" aria-label={t("Đổi vị trí {0}", name)}>
      <button type="button" className="plain" disabled={action.pending} aria-label={t("Đưa {0} lên", name)}
        title={t("Đưa {0} lên", name)} onClick={() => void move('up')}><ArrowUp size={16} aria-hidden="true"/></button>
      <button type="button" className="plain" disabled={action.pending} aria-label={t("Đưa {0} xuống", name)}
        title={t("Đưa {0} xuống", name)} onClick={() => void move('down')}><ArrowDown size={16} aria-hidden="true"/></button>
    </div>
    {notice && <small role="status">{notice}</small>}{action.feedback}
  </div>;
}
