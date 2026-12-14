import { SocialRegistration } from '@/features/auth/customer-access';

export const metadata = { title: 'Hoàn tất đăng ký Zalo | JUEE POS' };

export default function Page() {
  return <SocialRegistration provider="zalo"/>;
}
