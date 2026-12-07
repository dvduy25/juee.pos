import { BusinessDashboard } from '@/features/dashboard/business';
import { redirect } from 'next/navigation';
import { dashboardHref } from '@/features/dashboard/navigation';
import { companyHref } from '@/features/company/navigation';
import { takeawayMenuHref } from '@/types/business';

export default async function Page({ params, searchParams }: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ tab?: string; bill?: string; takeaway?: string; session?: string; orders?: string; order?: string; new?: string }>;
}) {
  const { section } = await params;
  if (section === 'pos') {
    const { takeaway, session, orders } = await searchParams;
    if (takeaway === '1') redirect(typeof session === 'string' && session ? takeawayMenuHref(session) :
      orders === '1' ? dashboardHref('takeaway') : takeawayMenuHref());
  }
  if (section === 'inventory') redirect('/dashboard/company?tab=warehouse');
  if (section === 'branches') redirect('/dashboard/company?tab=branches');
  if (section === 'booking-requests') redirect(companyHref(section));
  if (section === 'staff') redirect('/dashboard/company?tab=staff');
  if (section === 'member-plans') redirect('/dashboard/company?tab=member-plans');
  if (section === 'member-devices') redirect('/dashboard/company?tab=member-check-in');
  if (section === 'products' || section === 'categories' || section === 'ticket-types') redirect(dashboardHref(section));
  if (section === 'settings') {
    const { tab } = await searchParams;
    if (tab === 'products' || tab === 'categories') redirect(dashboardHref(tab));
    redirect(`/dashboard/company?tab=${tab === 'buffet' ? 'buffet' : 'tables'}`);
  }
  const bill = section === 'payments' ? (await searchParams).bill : undefined;
  const takeawayView = section === 'takeaway' ? await searchParams : undefined;
  const takeawayOrdering = !!(takeawayView?.session || takeawayView?.new === '1' ||
    (takeawayView?.order && /^[a-f0-9]{24}$/.test(takeawayView.order)));
  return <BusinessDashboard section={section === 'choose-branch' ? undefined : section} bill={typeof bill === 'string' && /^[a-f0-9]{24}$/.test(bill) ? bill : undefined}
    takeawayOrdering={takeawayOrdering}/>;
}
