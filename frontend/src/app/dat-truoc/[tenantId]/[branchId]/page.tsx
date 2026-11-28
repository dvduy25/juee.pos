import { notFound } from 'next/navigation';
import { PublicBooking } from '@/features/booking/public-booking';
import './table-booking.css';

export const metadata = { title: 'Đặt trước | JUEE POS', robots: { index: false, follow: false } };
const addressPart = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-f0-9]{24})?$/i;

export default async function Page({ params }: { params: Promise<{ tenantId: string; branchId: string }> }) {
  const { tenantId, branchId } = await params;
  if (![tenantId, branchId].every(part => part.length <= 90 && addressPart.test(part))) notFound();
  return <PublicBooking key={`${tenantId}/${branchId}`} tenantId={tenantId} branchId={branchId}/>;
}
