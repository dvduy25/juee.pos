'use client';

import { State } from '@/components/business-ui';
import { useData } from '@/hooks/use-business';
import type { TableResponse } from '@/types/business';
import { BookingRequests } from '../company/booking-requests';

export function TableBookings() {
  const tables = useData<TableResponse>('/tables', 6000);
  return <>
    <State query={tables}/>
    <BookingRequests deskTables={tables.data?.tables ?? []} onReview={() => void tables.refetch()}/>
  </>;
}
