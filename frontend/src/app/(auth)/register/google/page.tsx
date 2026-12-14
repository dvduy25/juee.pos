import { SocialRegistration } from '@/features/auth/customer-access';

export const metadata = { title: 'Hoàn tất đăng ký Google | JUEE POS' };

export default function Page() {
  return <SocialRegistration provider="google"/>;
}
