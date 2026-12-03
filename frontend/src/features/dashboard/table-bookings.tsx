'use client';

import { State } from '@/components/business-ui';
import { useBusiness, useData } from '@/hooks/use-business';
import { usesTables, type TableResponse } from '@/types/business';
import { BookingRequests } from '../company/booking-requests';

export function TableBookings() {
  const { branch } = useBusiness();
  const dining = usesTables(branch.mode);
  const tables = useData<TableResponse>('/tables', 6000, dining);
  return <>
    {dining && <State query={tables}/>}
    <BookingRequests desk deskTables={dining ? tables.data?.tables ?? [] : undefined} onReview={dining ? () => void tables.refetch() : undefined}/>
  </>;
}
